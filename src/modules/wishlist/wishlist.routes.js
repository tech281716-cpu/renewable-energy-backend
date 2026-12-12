import { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { requireRole } from '../../middleware/roles/require-role.js'
import { createWishlistController } from './wishlist.controller.js'
import { createWishlistService } from './wishlist.service.js'

export function createWishlistRouter(pool) {
  const router = Router()
  const service = createWishlistService(pool)
  const controller = createWishlistController(service)

  router.use('/buyer/wishlist', requireAuth(pool), requireRole('buyer'))
  router.get('/buyer/wishlist', controller.list)
  router.post('/buyer/wishlist/:productId', controller.add)
  router.delete('/buyer/wishlist/:productId', controller.remove)

  return router
}
