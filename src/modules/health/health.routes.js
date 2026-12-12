import { Router } from 'express'

export function createHealthRouter(pool, logger = console) {
  const router = Router()

  router.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1')
      return res.status(200).json({
        success: true,
        data: { status: 'healthy', database: 'connected' },
        meta: { requestId: res.getHeader('X-Request-Id') },
      })
    } catch (error) {
      logger.warn?.(JSON.stringify({
        event: 'health_check_failed',
        requestId: _req.id,
        code: typeof error?.code === 'string' ? error.code : 'database_error',
        errno: Number.isInteger(error?.errno) ? error.errno : undefined,
      }))
      return res.status(503).json({
        success: false,
        error: { code: 'database_unavailable', message: 'The service is temporarily unavailable.' },
        meta: { requestId: res.getHeader('X-Request-Id') },
      })
    }
  })

  return router
}
