import { evaluateProductCompleteness } from './product.constants.js'
import {
  evaluateProductPurchaseEligibility,
  evaluateProductVisibility,
  getSellerApprovedCategories,
} from './product-eligibility.js'

export async function listSelectableCatalogOptions(pool, sellerId = null) {
  const categories = sellerId
    ? await getSellerApprovedCategories(pool, sellerId)
    : (
        await pool.query(
          `SELECT id, parent_id AS parentId, name, slug, description, sort_order AS sortOrder
           FROM categories
           WHERE active = TRUE
           ORDER BY sort_order ASC, name ASC`,
        )
      )[0]
  const [brands] = await pool.query(
    `SELECT id, name, slug
     FROM brands
     WHERE active = TRUE
     ORDER BY name ASC`,
  )
  const [subsidies] = await pool.query(
    `SELECT id, name, slug, authority, amount_text AS amountText, official_url AS officialUrl
     FROM subsidy_schemes
     WHERE active = TRUE
     ORDER BY name ASC`,
  )
  return { categories, brands, subsidies }
}

export async function findProductRowById(executor, productId, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? 'FOR UPDATE' : ''
  const [rows] = await executor.query(
    `SELECT p.id, p.seller_id AS sellerId, p.category_id AS categoryId, p.brand_id AS brandId,
            p.sku, p.slug, p.title, p.short_summary AS shortSummary, p.description,
            p.price_paise AS pricePaise, p.stock_on_hand AS stockOnHand, p.reserved_qty AS reservedQty,
            p.warranty_months AS warrantyMonths, p.capacity_value AS capacityValue, p.capacity_unit AS capacityUnit,
            p.status, p.review_note AS reviewNote, p.reviewed_by AS reviewedBy,
            p.reviewed_at AS reviewedAt, p.published_at AS publishedAt,
            p.created_at AS createdAt, p.updated_at AS updatedAt,
            c.name AS categoryName, c.active AS categoryActive,
            b.name AS brandName, b.active AS brandActive,
            sp.user_id AS sellerUserId, sp.store_name AS storeName, sp.business_name AS businessName,
            sp.kyc_status AS sellerKycStatus, sp.state_code AS sellerStateCode,
            u.status AS sellerUserStatus, u.email AS sellerEmail, u.full_name AS sellerOwnerName,
            EXISTS (
              SELECT 1 FROM seller_categories sc
              WHERE sc.seller_id = p.seller_id AND sc.category_id = p.category_id AND sc.status = 'approved'
            ) AS sellerCategoryApproved
     FROM products p
     INNER JOIN categories c ON c.id = p.category_id
     LEFT JOIN brands b ON b.id = p.brand_id
     INNER JOIN seller_profiles sp ON sp.id = p.seller_id
     INNER JOIN users u ON u.id = sp.user_id
     WHERE p.id = ?
     LIMIT 1 ${lockSql}`,
    [productId],
  )
  const row = rows[0] || null
  if (!row) return null
  return {
    ...row,
    categoryActive: Boolean(row.categoryActive),
    brandActive: row.brandId === null ? true : Boolean(row.brandActive),
    sellerCategoryApproved: Boolean(row.sellerCategoryApproved),
    pricePaise: Number(row.pricePaise),
    stockOnHand: Number(row.stockOnHand),
    reservedQty: Number(row.reservedQty),
    warrantyMonths: Number(row.warrantyMonths),
    capacityValue: row.capacityValue === null ? null : Number(row.capacityValue),
  }
}

export async function listProductImages(executor, productId) {
  const [rows] = await executor.query(
    `SELECT id, product_id AS productId, object_key AS objectKey, alt_text AS altText,
            sort_order AS sortOrder, created_at AS createdAt
     FROM product_images
     WHERE product_id = ?
     ORDER BY sort_order ASC, id ASC`,
    [productId],
  )
  return rows.map((r, idx) => ({
    id: r.id,
    productId: r.productId,
    altText: r.altText,
    sortOrder: Number(r.sortOrder),
    isPrimary: idx === 0,
    createdAt: r.createdAt,
  }))
}

export async function findProductImageWithOwner(executor, productId, imageId) {
  const [rows] = await executor.query(
    `SELECT pi.id, pi.product_id AS productId, pi.object_key AS objectKey, pi.alt_text AS altText,
            pi.sort_order AS sortOrder, p.seller_id AS sellerId, p.status AS productStatus
     FROM product_images pi
     INNER JOIN products p ON p.id = pi.product_id
     WHERE pi.id = ? AND pi.product_id = ?
     LIMIT 1`,
    [imageId, productId],
  )
  return rows[0] || null
}

export async function listProductSpecifications(executor, productId) {
  const [rows] = await executor.query(
    `SELECT id, product_id AS productId, spec_key AS specKey, spec_value AS specValue,
            unit, sort_order AS sortOrder
     FROM product_specifications
     WHERE product_id = ?
     ORDER BY sort_order ASC, id ASC`,
    [productId],
  )
  return rows
}

export async function listProductSubsidies(executor, productId) {
  const [rows] = await executor.query(
    `SELECT ps.product_id AS productId, ps.scheme_id AS schemeId, ps.review_status AS reviewStatus,
            ps.review_note AS reviewNote, ps.reviewed_by AS reviewedBy, ps.reviewed_at AS reviewedAt,
            ss.name AS schemeName, ss.slug AS schemeSlug, ss.authority, ss.amount_text AS amountText,
            ss.official_url AS officialUrl, ss.active AS schemeActive
     FROM product_subsidies ps
     INNER JOIN subsidy_schemes ss ON ss.id = ps.scheme_id
     WHERE ps.product_id = ?
     ORDER BY ss.name ASC`,
    [productId],
  )
  return rows.map((r) => ({ ...r, schemeActive: Boolean(r.schemeActive) }))
}

export async function getProductDetailAggregate(executor, productId) {
  const product = await findProductRowById(executor, productId)
  if (!product) return null

  const [images, specifications, subsidies] = await Promise.all([
    listProductImages(executor, productId),
    listProductSpecifications(executor, productId),
    listProductSubsidies(executor, productId),
  ])

  const completeness = evaluateProductCompleteness({
    product,
    specsCount: specifications.length,
    imagesCount: images.length,
  })
  const visibility = evaluateProductVisibility(product)
  const purchase = evaluateProductPurchaseEligibility(product)

  return {
    ...product,
    isPublished: product.status === 'approved' && Boolean(product.publishedAt),
    availableQty: purchase.availableQty,
    isVisible: visibility.isVisible,
    visibilityReasons: visibility.reasons,
    isPurchasable: purchase.isPurchasable,
    purchaseReasons: purchase.reasons,
    completeness,
    images,
    specifications,
    subsidies,
  }
}
