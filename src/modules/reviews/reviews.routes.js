import { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { requireRole } from '../../middleware/roles/require-role.js'
import { createReviewsController } from './reviews.controller.js'
import { createReviewsService } from './reviews.service.js'

export function createReviewsRouter(pool) {
  const router = Router()
  const service = createReviewsService(pool)
  const controller = createReviewsController(service)

  // Public product reviews
  router.get('/catalog/products/:slug/reviews', controller.listPublicBySlug)

  // Buyer verified-purchase reviews
  router.get('/buyer/products/:productId/review-eligibility', requireAuth(pool), requireRole('buyer'), controller.getBuyerEligibility)
  router.post('/buyer/products/:productId/reviews', requireAuth(pool), requireRole('buyer'), controller.createBuyerReview)
  router.patch('/buyer/reviews/:id', requireAuth(pool), requireRole('buyer'), controller.updateBuyerReview)

  // Admin moderation
  router.get('/admin/reviews', requireAuth(pool), requireRole('admin'), controller.listAdminReviews)
  router.patch('/admin/reviews/:id/moderate', requireAuth(pool), requireRole('admin'), controller.moderateAdminReview)

  return router
}
