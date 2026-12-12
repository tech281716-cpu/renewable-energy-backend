import { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { createAuthRateLimiter } from '../../middleware/rate-limit/rate-limit.js'
import { createAuthController } from './auth.controller.js'
import { createAuthService } from './auth.service.js'

export function createAuthRouter(pool) {
  const router = Router()
  const authService = createAuthService(pool)
  const controller = createAuthController(authService)
  const authLimiter = createAuthRateLimiter()

  router.post('/auth/buyer/register', authLimiter, controller.registerBuyer)
  router.post('/auth/seller/register', authLimiter, controller.registerSeller)
  router.post('/auth/login', authLimiter, controller.login)
  router.post('/auth/logout', controller.logout)
  router.get('/auth/me', requireAuth(pool), controller.me)

  return router
}
