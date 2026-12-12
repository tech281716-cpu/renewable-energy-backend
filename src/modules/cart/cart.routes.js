import { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { requireRole } from '../../middleware/roles/require-role.js'
import { createCartController } from './cart.controller.js'
import { createCartService } from './cart.service.js'

export function createCartRouter(pool) {
  const router = Router()
  const service = createCartService(pool)
  const controller = createCartController(service)

  router.use('/cart', requireAuth(pool), requireRole('buyer'))

  router.get('/cart', controller.getCart)
  router.post('/cart/items', controller.addItem)
  router.patch('/cart/items/:id', controller.updateItemQuantity)
  router.delete('/cart/items/:id', controller.removeItem)
  router.delete('/cart', controller.clearCart)

  return router
}
