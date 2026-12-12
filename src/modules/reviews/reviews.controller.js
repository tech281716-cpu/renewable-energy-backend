import { parseWithSchema } from '../auth/auth.validators.js'
import { parsePositiveIntId } from '../buyer/buyer.validators.js'
import { productSlugParamSchema } from '../catalog/catalog.validators.js'
import {
  adminModerateReviewSchema,
  adminReviewListQuerySchema,
  reviewInputSchema,
} from './reviews.validators.js'

export function createReviewsController(service) {
  return {
    async listPublicBySlug(req, res, next) {
      try {
        const slug = parseWithSchema(productSlugParamSchema, req.params.slug)
        const data = await service.listPublicReviewsBySlug(slug)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getBuyerEligibility(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.productId, 'productId')
        const data = await service.getBuyerReviewEligibility(req.auth.user.id, productId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async createBuyerReview(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.productId, 'productId')
        const input = parseWithSchema(reviewInputSchema, req.body || {})
        const data = await service.createBuyerReview(req.auth.user.id, productId, input)
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateBuyerReview(req, res, next) {
      try {
        const reviewId = parsePositiveIntId(req.params.id, 'reviewId')
        const input = parseWithSchema(reviewInputSchema, req.body || {})
        const data = await service.updateBuyerReview(req.auth.user.id, reviewId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listAdminReviews(req, res, next) {
      try {
        const filters = parseWithSchema(adminReviewListQuerySchema, req.query || {})
        const data = await service.listAdminReviews(filters)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async moderateAdminReview(req, res, next) {
      try {
        const reviewId = parsePositiveIntId(req.params.id, 'reviewId')
        const input = parseWithSchema(adminModerateReviewSchema, req.body || {})
        const data = await service.moderateReview(req.auth.user.id, reviewId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },
  }
}
