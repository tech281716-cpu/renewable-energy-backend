import crypto from 'node:crypto'
import { isSellerEligibleToSell } from '../../middleware/roles/require-role.js'
import { reclaimExpiredReservationsForProducts } from '../checkout/inventory-reservations.service.js'
import { requireSellerCategoryPermission } from '../products/product-eligibility.js'
import { detectSafeProductImageSignature } from '../../services/storage/private-storage.js'
import { recordAuditLog } from '../audit/audit.repository.js'
import {
  ARCHIVABLE_PRODUCT_STATES,
  EDITABLE_PRODUCT_STATES,
  MAX_PRODUCT_IMAGES,
  MAX_PRODUCT_SPECS,
  SUBMITTABLE_PRODUCT_STATES,
  evaluateProductCompleteness,
  slugifyProductTitle,
} from '../products/product.constants.js'
import {
  findProductImageWithOwner,
  findProductRowById,
  getProductDetailAggregate,
  listProductImages,
  listProductSpecifications,
  listSelectableCatalogOptions,
} from '../products/products.repository.js'
import { listSellerProductsPaginated } from './seller.repository.js'

function createError(status, code, publicMessage, details) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  if (details) err.details = details
  return err
}

function assertActiveSeller(auth) {
  const user = auth?.user
  const sellerProfile = auth?.sellerProfile
  if (!user || user.role !== 'seller' || !sellerProfile) {
    throw createError(403, 'forbidden', 'Seller profile is required.')
  }
  if (user.status !== 'active') {
    throw createError(403, 'account_suspended', 'Seller account is suspended.')
  }
  return sellerProfile
}

function assertApprovedSeller(auth) {
  const sellerProfile = assertActiveSeller(auth)
  if (!isSellerEligibleToSell({ user: auth.user, sellerProfile })) {
    throw createError(403, 'seller_not_approved', 'Seller verification must be approved before performing this action.')
  }
  return sellerProfile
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

async function lockOwnedProduct(conn, sellerId, productId) {
  const product = await findProductRowById(conn, productId, { forUpdate: true })
  if (!product || Number(product.sellerId) !== Number(sellerId)) {
    throw createError(404, 'product_not_found', 'Product not found.')
  }
  return product
}

async function validateActiveCategoryAndBrand(executor, { categoryId, brandId }) {
  const [[cat]] = await executor.query('SELECT id, active FROM categories WHERE id = ? LIMIT 1', [categoryId])
  if (!cat || !cat.active) {
    throw createError(422, 'invalid_category', 'Select an active category.')
  }
  if (brandId !== null && brandId !== undefined) {
    const [[brand]] = await executor.query('SELECT id, active FROM brands WHERE id = ? LIMIT 1', [brandId])
    if (!brand || !brand.active) {
      throw createError(422, 'invalid_brand', 'Select an active brand.')
    }
  }
}

async function downgradeIfApproved(conn, product) {
  if (product.status === 'approved') {
    await conn.execute(
      `UPDATE products SET status = 'draft', published_at = NULL, updated_at = NOW(3) WHERE id = ?`,
      [product.id],
    )
    return true
  }
  await conn.execute(`UPDATE products SET updated_at = NOW(3) WHERE id = ?`, [product.id])
  return false
}

export function createSellerProductsService(pool, { storage }) {
  return {
    async getCatalogOptions(auth) {
      const sellerProfile = assertActiveSeller(auth)
      return listSelectableCatalogOptions(pool, sellerProfile.id)
    },

    async listProducts(auth, query) {
      const sellerProfile = assertActiveSeller(auth)
      return listSellerProductsPaginated(pool, sellerProfile.id, query)
    },

    async getProduct(auth, productId) {
      const sellerProfile = assertActiveSeller(auth)
      const detail = await getProductDetailAggregate(pool, productId)
      if (!detail || Number(detail.sellerId) !== Number(sellerProfile.id)) {
        throw createError(404, 'product_not_found', 'Product not found.')
      }
      return detail
    },

    async createProduct(auth, input, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)
      const baseSlug = input.slug || `${slugifyProductTitle(input.title)}-${crypto.randomBytes(3).toString('hex')}`

      const productId = await withTransaction(pool, async (conn) => {
        await validateActiveCategoryAndBrand(conn, { categoryId: input.categoryId, brandId: input.brandId })
        await requireSellerCategoryPermission(conn, sellerProfile.id, input.categoryId)
        try {
          const [result] = await conn.execute(
            `INSERT INTO products (
               seller_id, category_id, brand_id, sku, slug, title, short_summary, description,
               price_paise, stock_on_hand, reserved_qty, warranty_months, capacity_value, capacity_unit, status
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'draft')`,
            [
              sellerProfile.id,
              input.categoryId,
              input.brandId ?? null,
              input.sku,
              baseSlug,
              input.title,
              input.shortSummary ?? null,
              input.description,
              input.pricePaise,
              input.stockOnHand ?? 0,
              input.warrantyMonths ?? 12,
              input.capacityValue ?? null,
              input.capacityUnit ?? null,
            ],
          )
          await recordAuditLog(conn, {
            actorId: auth.user.id,
            action: 'seller.product_created',
            entityType: 'product',
            entityId: String(result.insertId),
            metadata: { sku: input.sku, categoryId: input.categoryId },
            ipAddress: requestMeta.ipAddress,
            userAgent: requestMeta.userAgent,
          })
          return result.insertId
        } catch (err) {
          if (err?.code === 'ER_DUP_ENTRY') {
            if (String(err.message).includes('uq_products_seller_sku')) {
              throw createError(409, 'duplicate_sku', 'You already have a product with this SKU.')
            }
            throw createError(409, 'duplicate_slug', 'A product with this slug already exists.')
          }
          throw err
        }
      })

      return getProductDetailAggregate(pool, productId)
    },

    async updateProduct(auth, productId, input, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      const reapprovalRequired = await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!EDITABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Product cannot be edited while under review or archived.')
        }

        const nextCategoryId = input.categoryId ?? product.categoryId
        const nextBrandId = input.brandId === undefined ? product.brandId : input.brandId
        if (input.categoryId !== undefined) {
          await requireSellerCategoryPermission(conn, sellerProfile.id, nextCategoryId)
        }
        if (input.categoryId !== undefined || input.brandId !== undefined) {
          await validateActiveCategoryAndBrand(conn, { categoryId: nextCategoryId, brandId: nextBrandId })
        }

        const materialChanged =
          (input.title !== undefined && input.title !== product.title) ||
          (input.sku !== undefined && input.sku !== product.sku) ||
          (input.categoryId !== undefined && Number(input.categoryId) !== Number(product.categoryId)) ||
          (input.brandId !== undefined && Number(input.brandId ?? 0) !== Number(product.brandId ?? 0)) ||
          (input.shortSummary !== undefined && (input.shortSummary ?? null) !== (product.shortSummary ?? null)) ||
          (input.description !== undefined && input.description !== product.description) ||
          (input.warrantyMonths !== undefined && Number(input.warrantyMonths) !== Number(product.warrantyMonths)) ||
          (input.capacityValue !== undefined && Number(input.capacityValue ?? 0) !== Number(product.capacityValue ?? 0)) ||
          (input.capacityUnit !== undefined && (input.capacityUnit ?? null) !== (product.capacityUnit ?? null))

        const needsReapproval = product.status === 'approved' && materialChanged
        const nextStatus = needsReapproval ? 'draft' : product.status
        const nextPublishedAt = needsReapproval ? null : product.publishedAt

        try {
          await conn.execute(
            `UPDATE products
             SET category_id = ?, brand_id = ?, sku = ?, title = ?, short_summary = ?, description = ?,
                 price_paise = ?, warranty_months = ?, capacity_value = ?, capacity_unit = ?,
                 status = ?, published_at = ?
             WHERE id = ?`,
            [
              nextCategoryId,
              nextBrandId ?? null,
              input.sku ?? product.sku,
              input.title ?? product.title,
              input.shortSummary === undefined ? product.shortSummary : input.shortSummary,
              input.description ?? product.description,
              input.pricePaise ?? product.pricePaise,
              input.warrantyMonths ?? product.warrantyMonths,
              input.capacityValue === undefined ? product.capacityValue : input.capacityValue,
              input.capacityUnit === undefined ? product.capacityUnit : input.capacityUnit,
              nextStatus,
              nextPublishedAt,
              product.id,
            ],
          )
        } catch (err) {
          if (err?.code === 'ER_DUP_ENTRY') {
            throw createError(409, 'duplicate_sku', 'You already have a product with this SKU.')
          }
          throw err
        }

        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_updated',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { reapprovalRequired: needsReapproval },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })

        return needsReapproval
      })

      const detail = await getProductDetailAggregate(pool, productId)
      return { ...detail, reapprovalRequired }
    },

    async updateStock(auth, productId, { stockOnHand, note }, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      await withTransaction(pool, async (conn) => {
        let product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (product.status === 'archived') {
          throw createError(409, 'invalid_state', 'Archived products cannot adjust stock.')
        }
        const released = await reclaimExpiredReservationsForProducts(conn, [product.id])
        if (released.length > 0) {
          product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        }
        if (Number(stockOnHand) < Number(product.reservedQty)) {
          throw createError(
            409,
            'stock_below_reserved',
            `Stock on hand cannot be reduced below active reserved quantity (${product.reservedQty}).`,
          )
        }
        await conn.execute('UPDATE products SET stock_on_hand = ? WHERE id = ?', [stockOnHand, product.id])
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_stock_updated',
          entityType: 'product',
          entityId: String(product.id),
          metadata: {
            previousStockOnHand: product.stockOnHand,
            stockOnHand,
            reservedQty: product.reservedQty,
            note: note || null,
          },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async upsertSpecification(auth, productId, input, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!EDITABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Specifications cannot be changed while under review or archived.')
        }
        const existingSpecs = await listProductSpecifications(conn, product.id)
        const existingMatch = existingSpecs.find((s) => s.specKey.toLowerCase() === input.specKey.toLowerCase())
        if (!existingMatch && existingSpecs.length >= MAX_PRODUCT_SPECS) {
          throw createError(422, 'max_specs_exceeded', `Maximum ${MAX_PRODUCT_SPECS} specifications allowed per product.`)
        }

        if (existingMatch) {
          await conn.execute(
            'UPDATE product_specifications SET spec_value = ?, unit = ?, sort_order = ? WHERE id = ?',
            [input.specValue, input.unit ?? null, input.sortOrder ?? 0, existingMatch.id],
          )
        } else {
          await conn.execute(
            'INSERT INTO product_specifications (product_id, spec_key, spec_value, unit, sort_order) VALUES (?, ?, ?, ?, ?)',
            [product.id, input.specKey, input.specValue, input.unit ?? null, input.sortOrder ?? 0],
          )
        }

        const reapprovalRequired = await downgradeIfApproved(conn, product)
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_spec_upserted',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { specKey: input.specKey, reapprovalRequired },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async deleteSpecification(auth, productId, specId, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!EDITABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Specifications cannot be removed while under review or archived.')
        }
        const [result] = await conn.execute('DELETE FROM product_specifications WHERE id = ? AND product_id = ?', [specId, product.id])
        if (result.affectedRows === 0) {
          throw createError(404, 'spec_not_found', 'Specification not found.')
        }
        const reapprovalRequired = await downgradeIfApproved(conn, product)
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_spec_deleted',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { specId, reapprovalRequired },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async uploadImage(auth, productId, { file, fields }, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)
      const detected = detectSafeProductImageSignature(file.buffer)
      if (!detected) {
        throw createError(422, 'invalid_file_type', 'Only valid PNG, JPEG, or WebP raster images are accepted.')
      }

      let storedObjectKey = null
      try {
        await withTransaction(pool, async (conn) => {
          const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
          if (!EDITABLE_PRODUCT_STATES.has(product.status)) {
            throw createError(409, 'invalid_state', 'Images cannot be uploaded while under review or archived.')
          }
          const existingImages = await listProductImages(conn, product.id)
          if (existingImages.length >= MAX_PRODUCT_IMAGES) {
            throw createError(422, 'max_images_exceeded', `Maximum ${MAX_PRODUCT_IMAGES} images allowed per product.`)
          }

          storedObjectKey = await storage.saveProductImage({
            productId: product.id,
            buffer: file.buffer,
            ext: detected.ext,
          })

          const nextSortOrder =
            fields.isPrimary === 'true'
              ? 0
              : existingImages.length === 0
                ? 0
                : Math.max(...existingImages.map((i) => i.sortOrder)) + 1

          if (fields.isPrimary === 'true' && existingImages.length > 0) {
            await conn.execute('UPDATE product_images SET sort_order = sort_order + 1 WHERE product_id = ?', [product.id])
          }

          await conn.execute(
            'INSERT INTO product_images (product_id, object_key, alt_text, sort_order) VALUES (?, ?, ?, ?)',
            [product.id, storedObjectKey, fields.altText || product.title, nextSortOrder],
          )

          const reapprovalRequired = await downgradeIfApproved(conn, product)
          await recordAuditLog(conn, {
            actorId: auth.user.id,
            action: 'seller.product_image_uploaded',
            entityType: 'product',
            entityId: String(product.id),
            metadata: { mimeType: detected.mimeType, reapprovalRequired },
            ipAddress: requestMeta.ipAddress,
            userAgent: requestMeta.userAgent,
          })
        })
      } catch (err) {
        if (storedObjectKey) {
          await storage.deleteDocument(storedObjectKey).catch(() => {})
        }
        throw err
      }

      return getProductDetailAggregate(pool, productId)
    },

    async updateImage(auth, productId, imageId, input, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!EDITABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Images cannot be modified while under review or archived.')
        }
        const images = await listProductImages(conn, product.id)
        const target = images.find((i) => Number(i.id) === Number(imageId))
        if (!target) {
          throw createError(404, 'image_not_found', 'Product image not found.')
        }

        if (input.isPrimary) {
          await conn.execute('UPDATE product_images SET sort_order = sort_order + 1 WHERE product_id = ? AND id <> ?', [
            product.id,
            imageId,
          ])
        }

        const nextSort = input.isPrimary ? 0 : (input.sortOrder ?? target.sortOrder)
        const nextAlt = input.altText ?? target.altText
        await conn.execute('UPDATE product_images SET alt_text = ?, sort_order = ? WHERE id = ? AND product_id = ?', [
          nextAlt,
          nextSort,
          imageId,
          product.id,
        ])

        const reapprovalRequired = await downgradeIfApproved(conn, product)
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_image_updated',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { imageId, reapprovalRequired },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async deleteImage(auth, productId, imageId, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      const removedKey = await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!EDITABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Images cannot be removed while under review or archived.')
        }
        const img = await findProductImageWithOwner(conn, product.id, imageId)
        if (!img) {
          throw createError(404, 'image_not_found', 'Product image not found.')
        }
        await conn.execute('DELETE FROM product_images WHERE id = ? AND product_id = ?', [imageId, product.id])
        const reapprovalRequired = await downgradeIfApproved(conn, product)
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_image_deleted',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { imageId, reapprovalRequired },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
        return img.objectKey
      })

      await storage.deleteDocument(removedKey).catch(() => {})
      return getProductDetailAggregate(pool, productId)
    },

    async getImageContent(auth, productId, imageId) {
      const sellerProfile = assertActiveSeller(auth)
      const img = await findProductImageWithOwner(pool, productId, imageId)
      if (!img || Number(img.sellerId) !== Number(sellerProfile.id)) {
        throw createError(404, 'image_not_found', 'Product image not found.')
      }
      const buffer = await storage.readDocument(img.objectKey)
      const detected = detectSafeProductImageSignature(buffer)
      return {
        buffer,
        mimeType: detected?.mimeType || 'application/octet-stream',
        ext: detected?.ext || 'bin',
      }
    },

    async proposeSubsidy(auth, productId, { schemeId }, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!EDITABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Subsidy proposals cannot be changed while under review or archived.')
        }
        const [[scheme]] = await conn.query('SELECT id, active FROM subsidy_schemes WHERE id = ? LIMIT 1', [schemeId])
        if (!scheme || !scheme.active) {
          throw createError(422, 'invalid_subsidy', 'Select an active administrator-approved subsidy scheme.')
        }
        await conn.execute(
          `INSERT INTO product_subsidies (product_id, scheme_id, review_status)
           VALUES (?, ?, 'pending')
           ON DUPLICATE KEY UPDATE review_status = 'pending', review_note = NULL, reviewed_by = NULL, reviewed_at = NULL`,
          [product.id, schemeId],
        )
        const reapprovalRequired = await downgradeIfApproved(conn, product)
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_subsidy_proposed',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { schemeId, reapprovalRequired },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async removeSubsidy(auth, productId, schemeId, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!EDITABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Subsidy proposals cannot be removed while under review or archived.')
        }
        const [res] = await conn.execute('DELETE FROM product_subsidies WHERE product_id = ? AND scheme_id = ?', [
          product.id,
          schemeId,
        ])
        if (res.affectedRows === 0) {
          throw createError(404, 'subsidy_not_found', 'Subsidy association not found.')
        }
        const reapprovalRequired = await downgradeIfApproved(conn, product)
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_subsidy_removed',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { schemeId, reapprovalRequired },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async submitProduct(auth, productId, requestMeta) {
      const sellerProfile = assertApprovedSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!SUBMITTABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Only draft or rejected products can be submitted for review.')
        }
        await validateActiveCategoryAndBrand(conn, { categoryId: product.categoryId, brandId: product.brandId })
        await requireSellerCategoryPermission(conn, sellerProfile.id, product.categoryId)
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
          throw createError(
            422,
            'incomplete_product',
            `Complete all required fields, at least 1 specification, and at least 1 image (${completeness.missing.join(', ')}).`,
            completeness,
          )
        }

        await conn.execute(
          `UPDATE products SET status = 'pending_review', review_note = NULL, published_at = NULL WHERE id = ?`,
          [product.id],
        )
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_submitted',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { sku: product.sku },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async publishProduct(auth, productId, requestMeta) {
      const sellerProfile = assertApprovedSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (product.status !== 'approved') {
          throw createError(409, 'invalid_state', 'Only approved products can be published.')
        }
        await validateActiveCategoryAndBrand(conn, { categoryId: product.categoryId, brandId: product.brandId })
        await requireSellerCategoryPermission(conn, sellerProfile.id, product.categoryId)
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
          throw createError(422, 'incomplete_product', 'Product is incomplete and cannot be published.', completeness)
        }

        await conn.execute('UPDATE products SET published_at = NOW(3) WHERE id = ?', [product.id])
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_published',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { sku: product.sku },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async unpublishProduct(auth, productId, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (product.status !== 'approved') {
          throw createError(409, 'invalid_state', 'Only approved products can be unpublished.')
        }
        await conn.execute('UPDATE products SET published_at = NULL WHERE id = ?', [product.id])
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_unpublished',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { sku: product.sku },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },

    async archiveProduct(auth, productId, requestMeta) {
      const sellerProfile = assertActiveSeller(auth)

      await withTransaction(pool, async (conn) => {
        const product = await lockOwnedProduct(conn, sellerProfile.id, productId)
        if (!ARCHIVABLE_PRODUCT_STATES.has(product.status)) {
          throw createError(409, 'invalid_state', 'Product cannot be archived in its current state.')
        }
        await conn.execute(`UPDATE products SET status = 'archived', published_at = NULL WHERE id = ?`, [product.id])
        await recordAuditLog(conn, {
          actorId: auth.user.id,
          action: 'seller.product_archived',
          entityType: 'product',
          entityId: String(product.id),
          metadata: { previousStatus: product.status },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
      })

      return getProductDetailAggregate(pool, productId)
    },
  }
}
