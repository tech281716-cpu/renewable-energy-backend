import { recordAuditLog } from '../audit/audit.repository.js'
import {
  findBuyerReviewById,
  findBuyerReviewForProduct,
  findPublicProductIdBySlug,
  findReviewByIdForAdmin,
  findVerifiedDeliveredSellerOrderForProduct,
  findVisibleProductById,
  hasReviewsTable,
  insertProductReview,
  listAdminReviews,
  listPublishedProductReviews,
  moderateReviewById,
  updateBuyerProductReview,
} from './reviews.repository.js'

function createError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

export function createReviewsService(pool) {
  return {
    async listPublicReviewsBySlug(slug) {
      const product = await findPublicProductIdBySlug(pool, slug)
      if (!product) {
        throw createError(404, 'product_not_found', 'Product not found.')
      }
      const available = await hasReviewsTable(pool)
      if (!available) {
        return {
          summary: { avgRating: 0, reviewCount: 0, distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 } },
          items: [],
          tableAvailable: false,
        }
      }
      const data = await listPublishedProductReviews(pool, product.id)
      return { ...data, tableAvailable: true }
    },

    async getBuyerReviewEligibility(buyerId, productId) {
      const available = await hasReviewsTable(pool)
      const purchase = await findVerifiedDeliveredSellerOrderForProduct(pool, buyerId, productId)
      if (!available) {
        return {
          eligible: Boolean(purchase),
          hasReviewed: false,
          myReview: null,
          tableAvailable: false,
        }
      }
      const existing = await findBuyerReviewForProduct(pool, buyerId, productId)
      return {
        eligible: Boolean(purchase) && !existing,
        verifiedPurchase: Boolean(purchase),
        hasReviewed: Boolean(existing),
        myReview: existing,
        tableAvailable: true,
      }
    },

    async createBuyerReview(buyerId, productId, input) {
      const product = await findVisibleProductById(pool, productId)
      if (!product) {
        throw createError(404, 'product_not_found', 'Product not found.')
      }

      const purchase = await findVerifiedDeliveredSellerOrderForProduct(pool, buyerId, productId)
      if (!purchase) {
        throw createError(
          403,
          'verified_purchase_required',
          'Only customers with a delivered order for this product can leave a review.',
        )
      }

      const existing = await findBuyerReviewForProduct(pool, buyerId, productId)
      if (existing) {
        throw createError(409, 'review_already_exists', 'You have already reviewed this product. You can edit your existing review.')
      }

      try {
        const reviewId = await insertProductReview(pool, {
          productId,
          buyerId,
          sellerOrderId: purchase.sellerOrderId,
          rating: input.rating,
          title: input.title,
          comment: input.comment,
        })
        const created = await findBuyerReviewById(pool, reviewId, buyerId)
        return { review: created }
      } catch (err) {
        if (err?.code === 'ER_DUP_ENTRY') {
          throw createError(409, 'review_already_exists', 'You have already reviewed this product.')
        }
        throw err
      }
    },

    async updateBuyerReview(buyerId, reviewId, input) {
      const existing = await findBuyerReviewById(pool, reviewId, buyerId)
      if (!existing) {
        throw createError(404, 'review_not_found', 'Review not found.')
      }
      await updateBuyerProductReview(pool, {
        reviewId,
        buyerId,
        rating: input.rating,
        title: input.title,
        comment: input.comment,
      })
      const updated = await findBuyerReviewById(pool, reviewId, buyerId)
      return { review: updated }
    },

    async listAdminReviews(filters) {
      const available = await hasReviewsTable(pool)
      if (!available) {
        return {
          items: [],
          pagination: { page: filters.page, pageSize: filters.pageSize, total: 0, totalPages: 1 },
          tableAvailable: false,
        }
      }
      const data = await listAdminReviews(pool, filters)
      return { ...data, tableAvailable: true }
    },

    async moderateReview(adminUserId, reviewId, input) {
      const existing = await findReviewByIdForAdmin(pool, reviewId)
      if (!existing) {
        throw createError(404, 'review_not_found', 'Review not found.')
      }
      await moderateReviewById(pool, {
        reviewId,
        status: input.status,
        moderationNote: input.moderationNote,
        adminUserId,
      })
      await recordAuditLog(pool, {
        actorId: adminUserId,
        action: `review_${input.status}`,
        entityType: 'product_review',
        entityId: reviewId,
        metadata: {
          previousStatus: existing.status,
          nextStatus: input.status,
          productId: existing.productId,
        },
      })
      return {
        reviewId,
        status: input.status,
        moderationNote: input.moderationNote,
      }
    },
  }
}
