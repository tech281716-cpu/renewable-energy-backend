import { detectSafeProductImageSignature } from '../../services/storage/private-storage.js'
import { recordAuditLog } from '../audit/audit.repository.js'
import { createNotification } from '../notifications/notifications.repository.js'
import { REVIEWABLE_PRODUCT_STATES, evaluateProductCompleteness } from '../products/product.constants.js'
import { requireSellerCategoryPermission } from '../products/product-eligibility.js'
import {
  findProductImageWithOwner,
  findProductRowById,
  getProductDetailAggregate,
  listProductImages,
  listProductSpecifications,
} from '../products/products.repository.js'

function createError(status, code, publicMessage, details) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  if (details) err.details = details
  return err
}

async function withTransaction(pool, work) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const result = await work(conn)
    await conn.commit()
    return result
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

function assertFreshRevision(product, expectedUpdatedAt) {
  if (!expectedUpdatedAt) return
  const actualIso = new Date(product.updatedAt).toISOString()
  const expectedIso = new Date(expectedUpdatedAt).toISOString()
  if (actualIso !== expectedIso) {
    throw createError(409, 'stale_revision', 'Product was modified since you loaded it. Refresh and try again.')
  }
}

export function createAdminProductsService(pool, { storage }) {
  return {
    async getProduct(productId) {
      const detail = await getProductDetailAggregate(pool, productId)
      if (!detail) throw createError(404, 'product_not_found', 'Product not found.')
      return detail
    },

    async getProductImageContent(productId, imageId) {
      const img = await findProductImageWithOwner(pool, productId, imageId)
      if (!img) throw createError(404, 'image_not_found', 'Product image not found.')
      const buffer = await storage.readDocument(img.objectKey)
      const detected = detectSafeProductImageSignature(buffer)
      return {
        buffer,
        mimeType: detected?.mimeType || 'application/octet-stream',
        ext: detected?.ext || 'bin',
      }
    },

    async approveProduct(adminUserId, productId, { note = null, expectedUpdatedAt } = {}) {
      await withTransaction(pool, async (conn) => {
        const product = await findProductRowById(conn, productId, { forUpdate: true })
        if (!product) throw createError(404, 'product_not_found', 'Product not found.')
        if (!REVIEWABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Only products pending review can be approved.')
        }
        assertFreshRevision(product, expectedUpdatedAt)

        if (product.sellerUserStatus !== 'active' || product.sellerKycStatus !== 'approved') {
          throw createError(409, 'seller_not_eligible', 'Seller must be active and KYC-approved before product approval.')
        }
        if (!product.categoryActive || (product.brandId !== null && !product.brandActive)) {
          throw createError(422, 'invalid_catalog_reference', 'Product category and brand must be active before approval.')
        }
        await requireSellerCategoryPermission(conn, product.sellerId, product.categoryId)

        const [images, specs] = await Promise.all([
          listProductImages(conn, product.id),
          listProductSpecifications(conn, product.id),
        ])
        const completeness = evaluateProductCompleteness({
          product,
          specsCount: specs.length,
          imagesCount: images.length,
        })
        if (!completeness.readyToSubmit) {
          throw createError(422, 'incomplete_product', 'Product is incomplete and cannot be approved.', completeness)
        }

        await conn.execute(
          `UPDATE products
           SET status = 'approved', review_note = ?, reviewed_by = ?, reviewed_at = NOW(3), published_at = NULL
           WHERE id = ?`,
          [note ?? null, adminUserId, product.id],
        )

        await createNotification(conn, {
          userId: product.sellerUserId,
          type: 'product_approved',
          title: 'Product approved',
          body: `Your product "${product.title}" has been approved and is ready to publish.`,
          entityType: 'product',
          entityId: product.id,
        })

        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.product_approved',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { sku: product.sku, sellerId: product.sellerId },
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async rejectProduct(adminUserId, productId, { reason, expectedUpdatedAt }) {
      await withTransaction(pool, async (conn) => {
        const product = await findProductRowById(conn, productId, { forUpdate: true })
        if (!product) throw createError(404, 'product_not_found', 'Product not found.')
        if (!REVIEWABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Only products pending review can be rejected.')
        }
        assertFreshRevision(product, expectedUpdatedAt)

        await conn.execute(
          `UPDATE products
           SET status = 'rejected', review_note = ?, reviewed_by = ?, reviewed_at = NOW(3), published_at = NULL
           WHERE id = ?`,
          [reason, adminUserId, product.id],
        )

        await createNotification(conn, {
          userId: product.sellerUserId,
          type: 'product_rejected',
          title: 'Product requires updates',
          body: `Your product "${product.title}" was rejected: ${reason}`,
          entityType: 'product',
          entityId: product.id,
        })

        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.product_rejected',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { sku: product.sku, reason },
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async unpublishProduct(adminUserId, productId, { reason }) {
      await withTransaction(pool, async (conn) => {
        const product = await findProductRowById(conn, productId, { forUpdate: true })
        if (!product) throw createError(404, 'product_not_found', 'Product not found.')
        if (product.status !== 'approved') {
          throw createError(409, 'invalid_state', 'Only approved products can be unpublished.')
        }

        await conn.execute(
          `UPDATE products SET status = 'rejected', published_at = NULL, review_note = ?, reviewed_by = ?, reviewed_at = NOW(3) WHERE id = ?`,
          [reason, adminUserId, product.id],
        )

        await createNotification(conn, {
          userId: product.sellerUserId,
          type: 'product_unpublished',
          title: 'Product unpublished by administrator',
          body: `Your product "${product.title}" was unpublished: ${reason}`,
          entityType: 'product',
          entityId: product.id,
        })

        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.product_unpublished',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { sku: product.sku, reason },
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async archiveProduct(adminUserId, productId, { reason }) {
      await withTransaction(pool, async (conn) => {
        const product = await findProductRowById(conn, productId, { forUpdate: true })
        if (!product) throw createError(404, 'product_not_found', 'Product not found.')
        if (product.status === 'archived') {
          throw createError(409, 'invalid_state', 'Product is already archived.')
        }

        await conn.execute(
          `UPDATE products
           SET status = 'archived', published_at = NULL, review_note = ?, reviewed_by = ?, reviewed_at = NOW(3)
           WHERE id = ?`,
          [reason, adminUserId, product.id],
        )

        await createNotification(conn, {
          userId: product.sellerUserId,
          type: 'product_archived',
          title: 'Product archived by administrator',
          body: `Your product "${product.title}" was archived: ${reason}`,
          entityType: 'product',
          entityId: product.id,
        })

        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.product_archived',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { sku: product.sku, reason },
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async reviewProductSubsidy(adminUserId, productId, schemeId, { reviewStatus, reviewNote = null }) {
      await withTransaction(pool, async (conn) => {
        const product = await findProductRowById(conn, productId, { forUpdate: true })
        if (!product) throw createError(404, 'product_not_found', 'Product not found.')
        const [res] = await conn.execute(
          `UPDATE product_subsidies
           SET review_status = ?, review_note = ?, reviewed_by = ?, reviewed_at = NOW(3)
           WHERE product_id = ? AND scheme_id = ?`,
          [reviewStatus, reviewNote ?? null, adminUserId, product.id, schemeId],
        )
        if (res.affectedRows === 0) {
          throw createError(404, 'subsidy_not_found', 'Product subsidy association not found.')
        }
        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.product_subsidy_reviewed',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { schemeId, reviewStatus },
        })
      })

      return getProductDetailAggregate(pool, productId)
    },
  }
}
