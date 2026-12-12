import { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { requireRole } from '../../middleware/roles/require-role.js'
import { createCheckoutController } from './checkout.controller.js'
import { createCheckoutService } from './checkout.service.js'

export function createCheckoutRouter(pool) {
  const router = Router()
  const service = createCheckoutService(pool)
  const controller = createCheckoutController(service)

  router.use('/checkout', requireAuth(pool), requireRole('buyer'))
  router.post('/checkout/preview', controller.preview)
  router.post('/checkout', controller.confirm)

  return router
}
