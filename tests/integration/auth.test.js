import cookieParser from 'cookie-parser'
import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { requireAuth } from '../../src/middleware/auth/require-auth.js'
import { requireApprovedSeller, requireRole } from '../../src/middleware/roles/require-role.js'
import { hashPassword } from '../../src/modules/auth/password.js'

const ORIGIN = 'http://127.0.0.1:5173'
const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

function makeAppWithMockPool(pool) {
  return createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })
}

function makeMiddlewareTestApp(pool) {
  const app = express()
  app.use(cookieParser())
  app.get('/test/seller-only', requireAuth(pool), requireRole('seller'), (_req, res) => {
    res.status(200).json({ ok: true })
  })
  app.get('/test/approved-seller-only', requireAuth(pool), requireApprovedSeller, (_req, res) => {
    res.status(200).json({ ok: true })
  })
  return app
}

describe('authentication and authorization HTTP API', () => {
  afterEach(() => vi.clearAllMocks())

  it('rejects state-changing requests with missing or foreign Origin', async () => {
    const pool = { query: vi.fn() }
    const app = makeAppWithMockPool(pool)

    const missingOrigin = await request(app).post('/api/v1/auth/login').send({ email: 'a@b.com', password: 'x' }).expect(403)
    expect(missingOrigin.body.error.code).toBe('origin_rejected')

    const foreignOrigin = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ email: 'a@b.com', password: 'x' })
      .expect(403)
    expect(foreignOrigin.body.error.code).toBe('origin_rejected')
  })

  it('registers a buyer, normalizes email, and never exposes password hashes', async () => {
    const pool = {
      query: vi
        .fn()
        .mockResolvedValueOnce([{ insertId: 42 }])
        .mockResolvedValueOnce([{ insertId: 1 }]),
    }
    const app = makeAppWithMockPool(pool)

    const res = await request(app)
      .post('/api/v1/auth/buyer/register')
      .set('Origin', ORIGIN)
      .send({
        email: '  Buyer.One@Example.COM ',
        fullName: 'Buyer One',
        password: 'SolarBuyer#2026',
      })
      .expect(201)

    expect(res.body.success).toBe(true)
    expect(res.body.data.user).toEqual({
      id: 42,
      email: 'buyer.one@example.com',
      fullName: 'Buyer One',
      phone: null,
      role: 'buyer',
      status: 'active',
      emailVerifiedAt: null,
    })
    expect(JSON.stringify(res.body)).not.toContain('scrypt$')
  })

  it('rejects unexpected privileged fields and has no public admin registration route', async () => {
    const pool = { query: vi.fn() }
    const app = makeAppWithMockPool(pool)

    const res = await request(app)
      .post('/api/v1/auth/buyer/register')
      .set('Origin', ORIGIN)
      .send({
        email: 'bad@example.com',
        fullName: 'Bad Actor',
        password: 'SolarBuyer#2026',
        role: 'admin',
      })
      .expect(422)

    expect(res.body.error.code).toBe('validation_error')
    await request(app).post('/api/v1/auth/admin/register').set('Origin', ORIGIN).send({}).expect(404)
  })

  it('handles duplicate email on buyer registration with 409', async () => {
    const dupErr = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY', errno: 1062 })
    const pool = { query: vi.fn().mockRejectedValueOnce(dupErr) }
    const app = makeAppWithMockPool(pool)

    const res = await request(app)
      .post('/api/v1/auth/buyer/register')
      .set('Origin', ORIGIN)
      .send({
        email: 'dup@example.com',
        fullName: 'Dup User',
        password: 'SolarBuyer#2026',
      })
      .expect(409)

    expect(res.body.error.code).toBe('email_already_registered')
  })

  it('registers a seller in a transaction with initial draft KYC status', async () => {
    const conn = {
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      query: vi
        .fn()
        .mockResolvedValueOnce([{ insertId: 77 }])
        .mockResolvedValueOnce([{ insertId: 12 }])
        .mockResolvedValueOnce([{ insertId: 1 }]),
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
    }
    const pool = { getConnection: vi.fn().mockResolvedValue(conn) }
    const app = makeAppWithMockPool(pool)

    const res = await request(app)
      .post('/api/v1/auth/seller/register')
      .set('Origin', ORIGIN)
      .send({
        email: 'seller@example.com',
        fullName: 'Seller Owner',
        password: 'SolarSeller#2026',
        storeName: 'SunVolt Energy',
        businessName: 'SunVolt Energy Pvt Ltd',
        stateCode: 'MH',
      })
      .expect(201)

    expect(conn.beginTransaction).toHaveBeenCalledTimes(1)
    expect(conn.commit).toHaveBeenCalledTimes(1)
    expect(conn.release).toHaveBeenCalledTimes(1)
    expect(res.body.data.user.role).toBe('seller')
    expect(res.body.data.sellerProfile.kycStatus).toBe('draft')
  })

  it('rolls back seller registration transaction if profile creation fails', async () => {
    const conn = {
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      query: vi
        .fn()
        .mockResolvedValueOnce([{ insertId: 78 }])
        .mockRejectedValueOnce(new Error('DB failure')),
      commit: vi.fn(),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
    }
    const pool = { getConnection: vi.fn().mockResolvedValue(conn) }
    const app = makeAppWithMockPool(pool)

    await request(app)
      .post('/api/v1/auth/seller/register')
      .set('Origin', ORIGIN)
      .send({
        email: 'seller2@example.com',
        fullName: 'Seller Two',
        password: 'SolarSeller#2026',
        storeName: 'SunVolt Two',
        businessName: 'SunVolt Two LLP',
        stateCode: 'KA',
      })
      .expect(500)

    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(conn.release).toHaveBeenCalledTimes(1)
  })

  it('logs in, sets HttpOnly cookie, stores SHA-256 token hash, and enforces password/portal/status', async () => {
    const storedHash = await hashPassword('SolarBuyer#2026')
    const buyerRow = {
      id: 10,
      email: 'buyer@example.com',
      fullName: 'Buyer Test',
      phone: null,
      passwordHash: storedHash,
      role: 'buyer',
      status: 'active',
      emailVerifiedAt: null,
      sellerProfileId: null,
    }

    const insertedTokens = []
    const pool = {
      query: vi.fn(async (sql, params) => {
        if (sql.includes('FROM users u')) return [[buyerRow]]
        if (sql.includes('INSERT INTO sessions')) {
          insertedTokens.push(params[1])
          return [{ insertId: 500 }]
        }
        return [{ insertId: 1 }]
      }),
    }
    const app = makeAppWithMockPool(pool)

    // Wrong password
    await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'buyer@example.com', password: 'WrongPassword#2026', portal: 'buyer' })
      .expect(401)

    // Portal mismatch
    const mismatch = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'buyer@example.com', password: 'SolarBuyer#2026', portal: 'seller' })
      .expect(403)
    expect(mismatch.body.error.code).toBe('portal_role_mismatch')

    // Success
    const ok = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'buyer@example.com', password: 'SolarBuyer#2026', portal: 'buyer' })
      .expect(200)

    const setCookie = ok.headers['set-cookie']?.[0] || ''
    expect(setCookie).toContain('aminoweb_sid=')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')

    const rawCookieToken = setCookie.match(/aminoweb_sid=([^;]+)/)?.[1]
    expect(rawCookieToken).toMatch(/^[a-f0-9]{64}$/)
    expect(insertedTokens[0]).toMatch(/^[a-f0-9]{64}$/)
    expect(insertedTokens[0]).not.toBe(rawCookieToken)

    // Suspended account rejected
    buyerRow.status = 'suspended'
    const suspended = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'buyer@example.com', password: 'SolarBuyer#2026', portal: 'buyer' })
      .expect(403)
    expect(suspended.body.error.code).toBe('account_suspended')
  })

  it('validates /auth/me, role guards, revoked/expired sessions, and logout cookie clearing', async () => {
    const validToken = 'a'.repeat(64)
    let sessionActive = true
    let role = 'buyer'

    const pool = {
      query: vi.fn(async (sql) => {
        if (sql.includes('FROM sessions s')) {
          if (!sessionActive) return [[]]
          return [
            [
              {
                sessionId: 99,
                userId: 10,
                email: 'user@example.com',
                fullName: 'Test User',
                phone: null,
                role,
                userStatus: 'active',
                emailVerifiedAt: null,
                sellerProfileId: role === 'seller' ? 5 : null,
                storeName: role === 'seller' ? 'SunStore' : null,
                storeSlug: role === 'seller' ? 'sunstore-123' : null,
                businessName: role === 'seller' ? 'SunStore LLC' : null,
                kycStatus: role === 'seller' ? 'draft' : null,
                reviewNote: null,
              },
            ],
          ]
        }
        if (sql.includes('UPDATE sessions')) {
          if (sql.includes('revoked_at')) {
            const wasActive = sessionActive
            sessionActive = false
            return [{ affectedRows: wasActive ? 1 : 0 }]
          }
          return [{ affectedRows: 1 }]
        }
        return [{ insertId: 1 }]
      }),
    }

    const app = makeAppWithMockPool(pool)
    const guardApp = makeMiddlewareTestApp(pool)

    // Unauthenticated -> 401
    await request(app).get('/api/v1/auth/me').expect(401)
    await request(guardApp).get('/test/seller-only').expect(401)

    // Authenticated buyer -> /auth/me 200, /seller-only 403
    const meRes = await request(app).get('/api/v1/auth/me').set('Cookie', `aminoweb_sid=${validToken}`).expect(200)
    expect(meRes.body.data.user.role).toBe('buyer')
    await request(guardApp).get('/test/seller-only').set('Cookie', `aminoweb_sid=${validToken}`).expect(403)

    // Unapproved seller -> /seller-only 200, /approved-seller-only 403
    role = 'seller'
    await request(guardApp).get('/test/seller-only').set('Cookie', `aminoweb_sid=${validToken}`).expect(200)
    const notApproved = await request(guardApp)
      .get('/test/approved-seller-only')
      .set('Cookie', `aminoweb_sid=${validToken}`)
      .expect(403)
    expect(notApproved.body.error.code).toBe('seller_not_approved')

    // Logout clears cookie and revokes session; repeated logout is safe
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${validToken}`)
      .expect(200)
    expect(logoutRes.headers['set-cookie']?.[0]).toContain('aminoweb_sid=;')

    await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${validToken}`)
      .expect(200)

    // Revoked session rejected -> 401
    await request(app).get('/api/v1/auth/me').set('Cookie', `aminoweb_sid=${validToken}`).expect(401)
  })
})
