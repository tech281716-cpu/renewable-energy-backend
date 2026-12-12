import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { errorHandler, notFound } from '../../src/middleware/error-handler.js'

const quietLogger = { info: vi.fn(), error: vi.fn() }

describe('foundation HTTP API', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns a healthy envelope after verifying SELECT 1', async () => {
    const pool = { query: vi.fn().mockResolvedValue([[{ 1: 1 }]]) }
    const response = await request(createApp({ pool, logger: quietLogger, serveFrontend: false }))
      .get('/api/v1/health')
      .expect(200)

    expect(pool.query).toHaveBeenCalledWith('SELECT 1')
    expect(response.body).toEqual({
      success: true,
      data: { status: 'healthy', database: 'connected' },
      meta: { requestId: response.headers['x-request-id'] },
    })
  })

  it('returns a generic unhealthy envelope when the database is unavailable', async () => {
    const pool = { query: vi.fn().mockRejectedValue(new Error('private connection detail')) }
    const response = await request(createApp({ pool, logger: quietLogger, serveFrontend: false }))
      .get('/api/v1/health')
      .expect(503)

    expect(response.body).toEqual({
      success: false,
      error: { code: 'database_unavailable', message: 'The service is temporarily unavailable.' },
      meta: { requestId: response.headers['x-request-id'] },
    })
    expect(JSON.stringify(response.body)).not.toContain('private connection detail')
  })

  it('returns JSON for an unknown API route', async () => {
    const response = await request(createApp({ pool: { query: vi.fn() }, logger: quietLogger }))
      .get('/api/v1/missing')
      .expect(404)

    expect(response.body.success).toBe(false)
    expect(response.body.error.code).toBe('not_found')
    expect(response.headers['content-type']).toMatch(/application\/json/)
  })

  it('uses the centralized error envelope and hides internal messages', async () => {
    const app = express()
    app.use((req, res, next) => {
      req.id = 'test-request'
      res.setHeader('X-Request-Id', req.id)
      next()
    })
    app.get('/failure', () => { throw new Error('secret internal detail') })
    app.use(notFound)
    app.use(errorHandler)

    const response = await request(app).get('/failure').expect(500)
    expect(response.body).toEqual({
      success: false,
      error: { code: 'internal_error', message: 'An unexpected error occurred.' },
      meta: { requestId: 'test-request' },
    })
    expect(JSON.stringify(response.body)).not.toContain('secret internal detail')
  })
})
