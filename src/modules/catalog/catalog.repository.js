import {
  PUBLIC_ELIGIBILITY_SQL,
  PUBLIC_PRODUCT_JOINS,
  evaluateProductPurchaseEligibility,
} from '../products/product-eligibility.js'
import { hasReviewsTable } from '../reviews/reviews.repository.js'

function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, '\\$&')
}

export async function listPublicCategories(pool) {
  const [rows] = await pool.query(
    `SELECT c.id, c.name, c.slug, c.description, c.sort_order AS sortOrder,
            COUNT(CASE WHEN p.id IS NOT NULL THEN 1 END) AS eligibleProductCount
     FROM categories c
     LEFT JOIN products p ON p.category_id = c.id
       AND p.status = 'approved'
       AND p.published_at IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM seller_profiles sp
         INNER JOIN users u ON u.id = sp.user_id
         LEFT JOIN brands b ON b.id = p.brand_id
         WHERE sp.id = p.seller_id
           AND sp.kyc_status = 'approved'
           AND u.status = 'active'
           AND (p.brand_id IS NULL OR b.active = TRUE)
           AND EXISTS (
             SELECT 1 FROM seller_categories sc
             WHERE sc.seller_id = p.seller_id AND sc.category_id = p.category_id AND sc.status = 'approved'
           )
       )
     WHERE c.active = TRUE
     GROUP BY c.id, c.name, c.slug, c.description, c.sort_order
     ORDER BY c.sort_order ASC, c.name ASC`,
  )
  return rows.map((r) => ({ ...r, eligibleProductCount: Number(r.eligibleProductCount || 0) }))
}

export async function listPublicBrands(pool) {
  const [rows] = await pool.query(
    `SELECT b.id, b.name, b.slug,
            COUNT(CASE WHEN p.id IS NOT NULL THEN 1 END) AS eligibleProductCount
     FROM brands b
     LEFT JOIN products p ON p.brand_id = b.id
       AND p.status = 'approved'
       AND p.published_at IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM seller_profiles sp
         INNER JOIN users u ON u.id = sp.user_id
         INNER JOIN categories c ON c.id = p.category_id
         WHERE sp.id = p.seller_id
           AND sp.kyc_status = 'approved'
           AND u.status = 'active'
           AND c.active = TRUE
           AND EXISTS (
             SELECT 1 FROM seller_categories sc
             WHERE sc.seller_id = p.seller_id AND sc.category_id = p.category_id AND sc.status = 'approved'
           )
       )
     WHERE b.active = TRUE
     GROUP BY b.id, b.name, b.slug
     ORDER BY b.name ASC`,
  )
  return rows.map((r) => ({ ...r, eligibleProductCount: Number(r.eligibleProductCount || 0) }))
}

const SORT_SQL = {
  latest: 'p.published_at DESC, p.id DESC',
  price_asc: 'p.price_paise ASC, p.id DESC',
  price_desc: 'p.price_paise DESC, p.id DESC',
}

function buildPublicWhere(filters, { hasReviews = false } = {}) {
  const conditions = [PUBLIC_ELIGIBILITY_SQL]
  const params = []

  if (filters.q) {
    const like = `%${escapeLike(filters.q)}%`
    conditions.push(`(
      p.title LIKE ? ESCAPE '\\\\'
      OR p.short_summary LIKE ? ESCAPE '\\\\'
      OR p.description LIKE ? ESCAPE '\\\\'
      OR c.name LIKE ? ESCAPE '\\\\'
      OR b.name LIKE ? ESCAPE '\\\\'
      OR EXISTS (
        SELECT 1 FROM product_specifications ps_s
        WHERE ps_s.product_id = p.id
          AND (ps_s.spec_key LIKE ? ESCAPE '\\\\' OR ps_s.spec_value LIKE ? ESCAPE '\\\\')
      )
    )`)
    params.push(like, like, like, like, like, like, like)
  }

  if (filters.category) {
    conditions.push('c.slug = ?')
    params.push(filters.category)
  }

  if (filters.brand) {
    conditions.push('b.slug = ?')
    params.push(filters.brand)
  }

  if (filters.minPricePaise !== undefined) {
    conditions.push('p.price_paise >= ?')
    params.push(filters.minPricePaise)
  }

  if (filters.maxPricePaise !== undefined) {
    conditions.push('p.price_paise <= ?')
    params.push(filters.maxPricePaise)
  }

  if (filters.capacityUnit) {
    conditions.push('p.capacity_unit = ?')
    params.push(filters.capacityUnit)
    if (filters.minCapacity !== undefined) {
      conditions.push('p.capacity_value >= ?')
      params.push(filters.minCapacity)
    }
    if (filters.maxCapacity !== undefined) {
      conditions.push('p.capacity_value <= ?')
      params.push(filters.maxCapacity)
    }
  }

  if (filters.inStock === 'true') {
    conditions.push('(CAST(p.stock_on_hand AS SIGNED) - CAST(p.reserved_qty AS SIGNED)) > 0')
  } else if (filters.inStock === 'false') {
    conditions.push('(CAST(p.stock_on_hand AS SIGNED) - CAST(p.reserved_qty AS SIGNED)) <= 0')
  }

  if (filters.subsidy === 'true') {
    conditions.push(`EXISTS (
      SELECT 1 FROM product_subsidies ps2
      INNER JOIN subsidy_schemes ss2 ON ss2.id = ps2.scheme_id
      WHERE ps2.product_id = p.id AND ps2.review_status = 'approved' AND ss2.active = TRUE
    )`)
  }

  if (filters.state) {
    conditions.push('sp.state_code = ?')
    params.push(filters.state)
  }

  if (filters.specKey && filters.specValue) {
    conditions.push(`EXISTS (
      SELECT 1 FROM product_specifications ps_f
      WHERE ps_f.product_id = p.id
        AND ps_f.spec_key LIKE ? ESCAPE '\\\\'
        AND ps_f.spec_value LIKE ? ESCAPE '\\\\'
    )`)
    params.push(`%${escapeLike(filters.specKey)}%`, `%${escapeLike(filters.specValue)}%`)
  } else if (filters.specKey) {
    conditions.push(`EXISTS (
      SELECT 1 FROM product_specifications ps_f
      WHERE ps_f.product_id = p.id
        AND ps_f.spec_key LIKE ? ESCAPE '\\\\'
    )`)
    params.push(`%${escapeLike(filters.specKey)}%`)
  } else if (filters.specValue) {
    conditions.push(`EXISTS (
      SELECT 1 FROM product_specifications ps_f
      WHERE ps_f.product_id = p.id
        AND ps_f.spec_value LIKE ? ESCAPE '\\\\'
    )`)
    params.push(`%${escapeLike(filters.specValue)}%`)
  }

  if (filters.minRating !== undefined && hasReviews) {
    conditions.push(`COALESCE((
      SELECT AVG(pr_f.rating)
      FROM product_reviews pr_f
      WHERE pr_f.product_id = p.id AND pr_f.status = 'published'
    ), 0) >= ?`)
    params.push(filters.minRating)
  }

  return { whereSql: conditions.join(' AND '), params }
}

function mapPublicSummaryRow(row, { imagesByProduct, specsByProduct, subsidyProductIds, ratingsByProduct }) {
  const ratingInfo = ratingsByProduct.get(row.id) || { avgRating: 0, reviewCount: 0 }
  const purchase = evaluateProductPurchaseEligibility({
    status: 'approved',
    publishedAt: row.publishedAt,
    sellerKycStatus: 'approved',
    sellerUserStatus: 'active',
    categoryActive: true,
    brandId: row.brandId,
    brandActive: true,
    sellerCategoryApproved: true,
    stockOnHand: row.stockOnHand,
    reservedQty: row.reservedQty,
    pricePaise: row.pricePaise,
  })
  const primaryImage = imagesByProduct.get(row.id) || null
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    shortSummary: row.shortSummary,
    pricePaise: Number(row.pricePaise),
    warrantyMonths: Number(row.warrantyMonths),
    capacityValue: row.capacityValue === null ? null : Number(row.capacityValue),
    capacityUnit: row.capacityUnit,
    availableQty: purchase.availableQty,
    isVisible: true,
    isPurchasable: purchase.isPurchasable,
    availability: purchase.isPurchasable
      ? { kind: 'in_stock', label: `${purchase.availableQty} available` }
      : { kind: 'out_of_stock', label: 'Out of stock' },
    categoryName: row.categoryName,
    categorySlug: row.categorySlug,
    brandName: row.brandName || null,
    brandSlug: row.brandSlug || null,
    storeName: row.storeName,
    sellerStateCode: row.sellerStateCode,
    sellerVerified: true,
    primaryImageUrl: primaryImage ? `/api/v1/catalog/products/${row.slug}/images/${primaryImage.id}/content` : null,
    primaryImageAlt: primaryImage?.altText || row.title,
    specs: specsByProduct.get(row.id) || [],
    hasApprovedSubsidy: subsidyProductIds.has(row.id),
    avgRating: ratingInfo.avgRating,
    reviewCount: ratingInfo.reviewCount,
    publishedAt: row.publishedAt,
  }
}

async function hydrateProductSummaries(pool, rows, { hasReviews = false } = {}) {
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)

  const [imageRows] = await pool.query(
    `SELECT id, product_id AS productId, alt_text AS altText, sort_order AS sortOrder
     FROM product_images
     WHERE product_id IN (?)
     ORDER BY sort_order ASC, id ASC`,
    [ids],
  )
  const imagesByProduct = new Map()
  for (const img of imageRows) {
    if (!imagesByProduct.has(img.productId)) {
      imagesByProduct.set(img.productId, img)
    }
  }

  const [specRows] = await pool.query(
    `SELECT product_id AS productId, spec_key AS specKey, spec_value AS specValue, unit
     FROM product_specifications
     WHERE product_id IN (?)
     ORDER BY sort_order ASC, id ASC`,
    [ids],
  )
  const specsByProduct = new Map()
  for (const spec of specRows) {
    const arr = specsByProduct.get(spec.productId) || []
    if (arr.length < 3) {
      arr.push(`${spec.specKey}: ${spec.specValue}${spec.unit ? ` ${spec.unit}` : ''}`)
      specsByProduct.set(spec.productId, arr)
    }
  }

  const [subRows] = await pool.query(
    `SELECT DISTINCT ps.product_id AS productId
     FROM product_subsidies ps
     INNER JOIN subsidy_schemes ss ON ss.id = ps.scheme_id
     WHERE ps.product_id IN (?) AND ps.review_status = 'approved' AND ss.active = TRUE`,
    [ids],
  )
  const subsidyProductIds = new Set(subRows.map((r) => r.productId))

  const ratingsByProduct = new Map()
  if (hasReviews) {
    const [ratingRows] = await pool.query(
      `SELECT product_id AS productId,
              COALESCE(ROUND(AVG(rating), 1), 0) AS avgRating,
              COUNT(*) AS reviewCount
       FROM product_reviews
       WHERE product_id IN (?) AND status = 'published'
       GROUP BY product_id`,
      [ids],
    )
    for (const r of ratingRows) {
      ratingsByProduct.set(r.productId, {
        avgRating: Number(r.avgRating || 0),
        reviewCount: Number(r.reviewCount || 0),
      })
    }
  }

  return rows.map((row) =>
    mapPublicSummaryRow(row, { imagesByProduct, specsByProduct, subsidyProductIds, ratingsByProduct }),
  )
}

export async function listPublicProductsPaginated(pool, filters) {
  const hasReviews = await hasReviewsTable(pool)
  const { whereSql, params } = buildPublicWhere(filters, { hasReviews })
  const offset = (filters.page - 1) * filters.pageSize

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total
     FROM products p
     ${PUBLIC_PRODUCT_JOINS}
     WHERE ${whereSql}`,
    params,
  )

  let orderBySql = SORT_SQL[filters.sort] || SORT_SQL.latest
  const orderParams = []
  if (filters.sort === 'relevance' && filters.q) {
    orderBySql = `(CASE WHEN p.title LIKE ? ESCAPE '\\\\' THEN 0 ELSE 1 END) ASC, p.published_at DESC, p.id DESC`
    orderParams.push(`%${escapeLike(filters.q)}%`)
  } else if (filters.sort === 'rating_desc' && hasReviews) {
    orderBySql = `COALESCE((SELECT AVG(pr_s.rating) FROM product_reviews pr_s WHERE pr_s.product_id = p.id AND pr_s.status = 'published'), 0) DESC, p.published_at DESC, p.id DESC`
  } else if (filters.sort === 'relevance' || filters.sort === 'rating_desc') {
    orderBySql = SORT_SQL.latest
  }

  const [rows] = await pool.query(
    `SELECT p.id, p.slug, p.title, p.short_summary AS shortSummary, p.price_paise AS pricePaise,
            p.stock_on_hand AS stockOnHand, p.reserved_qty AS reservedQty,
            p.warranty_months AS warrantyMonths, p.capacity_value AS capacityValue, p.capacity_unit AS capacityUnit,
            p.published_at AS publishedAt, p.brand_id AS brandId,
            c.name AS categoryName, c.slug AS categorySlug,
            b.name AS brandName, b.slug AS brandSlug,
            sp.store_name AS storeName, sp.state_code AS sellerStateCode
     FROM products p
     ${PUBLIC_PRODUCT_JOINS}
     WHERE ${whereSql}
     ORDER BY ${orderBySql}
     LIMIT ? OFFSET ?`,
    [...params, ...orderParams, filters.pageSize, offset],
  )

  const items = await hydrateProductSummaries(pool, rows, { hasReviews })
  const totalCount = Number(total || 0)

  return {
    items,
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total: totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / filters.pageSize)),
    },
  }
}

export async function findPublicProductBySlug(pool, slug) {
  const [rows] = await pool.query(
    `SELECT p.id, p.slug, p.title, p.short_summary AS shortSummary, p.description,
            p.price_paise AS pricePaise, p.stock_on_hand AS stockOnHand, p.reserved_qty AS reservedQty,
            p.warranty_months AS warrantyMonths, p.capacity_value AS capacityValue, p.capacity_unit AS capacityUnit,
            p.published_at AS publishedAt, p.category_id AS categoryId, p.brand_id AS brandId,
            c.name AS categoryName, c.slug AS categorySlug,
            b.name AS brandName, b.slug AS brandSlug,
            sp.store_name AS storeName, sp.state_code AS sellerStateCode, sp.service_region AS sellerServiceRegion
     FROM products p
     ${PUBLIC_PRODUCT_JOINS}
     WHERE ${PUBLIC_ELIGIBILITY_SQL} AND p.slug = ?
     LIMIT 1`,
    [slug],
  )
  const product = rows[0] || null
  if (!product) return null

  const purchase = evaluateProductPurchaseEligibility({
    status: 'approved',
    publishedAt: product.publishedAt,
    sellerKycStatus: 'approved',
    sellerUserStatus: 'active',
    categoryActive: true,
    brandId: product.brandId,
    brandActive: true,
    sellerCategoryApproved: true,
    stockOnHand: product.stockOnHand,
    reservedQty: product.reservedQty,
    pricePaise: product.pricePaise,
  })

  const [images] = await pool.query(
    `SELECT id, alt_text AS altText, sort_order AS sortOrder
     FROM product_images
     WHERE product_id = ?
     ORDER BY sort_order ASC, id ASC`,
    [product.id],
  )

  const [specifications] = await pool.query(
    `SELECT id, spec_key AS specKey, spec_value AS specValue, unit
     FROM product_specifications
     WHERE product_id = ?
     ORDER BY sort_order ASC, id ASC`,
    [product.id],
  )

  const [subsidies] = await pool.query(
    `SELECT ss.id, ss.name, ss.slug, ss.authority, ss.summary, ss.eligibility,
            ss.amount_text AS amountText, ss.official_url AS officialUrl, ss.last_verified_at AS lastVerifiedAt
     FROM product_subsidies ps
     INNER JOIN subsidy_schemes ss ON ss.id = ps.scheme_id
     WHERE ps.product_id = ? AND ps.review_status = 'approved' AND ss.active = TRUE
     ORDER BY ss.name ASC`,
    [product.id],
  )

  const [relatedRows] = await pool.query(
    `SELECT p.id, p.slug, p.title, p.short_summary AS shortSummary, p.price_paise AS pricePaise,
            p.stock_on_hand AS stockOnHand, p.reserved_qty AS reservedQty,
            p.warranty_months AS warrantyMonths, p.capacity_value AS capacityValue, p.capacity_unit AS capacityUnit,
            p.published_at AS publishedAt, p.brand_id AS brandId,
            c.name AS categoryName, c.slug AS categorySlug,
            b.name AS brandName, b.slug AS brandSlug,
            sp.store_name AS storeName, sp.state_code AS sellerStateCode
     FROM products p
     ${PUBLIC_PRODUCT_JOINS}
     WHERE ${PUBLIC_ELIGIBILITY_SQL} AND p.category_id = ? AND p.id <> ?
     ORDER BY p.published_at DESC, p.id DESC
     LIMIT 4`,
    [product.categoryId, product.id],
  )
  const hasReviews = await hasReviewsTable(pool)
  let ratingSummary = { avgRating: 0, reviewCount: 0 }
  if (hasReviews) {
    const [[agg]] = await pool.query(
      `SELECT COALESCE(ROUND(AVG(rating), 1), 0) AS avgRating,
              COUNT(*) AS reviewCount
       FROM product_reviews
       WHERE product_id = ? AND status = 'published'`,
      [product.id],
    )
    ratingSummary = {
      avgRating: Number(agg?.avgRating || 0),
      reviewCount: Number(agg?.reviewCount || 0),
    }
  }

  const relatedProducts = await hydrateProductSummaries(pool, relatedRows, { hasReviews })

  return {
    id: product.id,
    slug: product.slug,
    title: product.title,
    shortSummary: product.shortSummary,
    description: product.description,
    pricePaise: Number(product.pricePaise),
    warrantyMonths: Number(product.warrantyMonths),
    capacityValue: product.capacityValue === null ? null : Number(product.capacityValue),
    capacityUnit: product.capacityUnit,
    availableQty: purchase.availableQty,
    isVisible: true,
    isPurchasable: purchase.isPurchasable,
    availability: purchase.isPurchasable
      ? { kind: 'in_stock', label: `${purchase.availableQty} available` }
      : { kind: 'out_of_stock', label: 'Out of stock' },
    categoryName: product.categoryName,
    categorySlug: product.categorySlug,
    brandName: product.brandName || null,
    brandSlug: product.brandSlug || null,
    storeName: product.storeName,
    sellerStateCode: product.sellerStateCode,
    sellerServiceRegion: product.sellerServiceRegion,
    sellerVerified: true,
    images: images.map((img, idx) => ({
      id: img.id,
      url: `/api/v1/catalog/products/${product.slug}/images/${img.id}/content`,
      altText: img.altText || product.title,
      isPrimary: idx === 0,
    })),
    specifications,
    approvedSubsidies: subsidies,
    avgRating: ratingSummary.avgRating,
    reviewCount: ratingSummary.reviewCount,
    subsidyDisclaimer:
      'Subsidy eligibility and benefit amounts depend on current official government rules and customer circumstances. AminoWeb does not guarantee subsidy approval.',
    relatedProducts,
    publishedAt: product.publishedAt,
  }
}

export async function findPublicProductImage(pool, slug, imageId) {
  const [rows] = await pool.query(
    `SELECT pi.id, pi.object_key AS objectKey
     FROM product_images pi
     INNER JOIN products p ON p.id = pi.product_id
     ${PUBLIC_PRODUCT_JOINS}
     WHERE ${PUBLIC_ELIGIBILITY_SQL} AND p.slug = ? AND pi.id = ?
     LIMIT 1`,
    [slug, imageId],
  )
  return rows[0] || null
}

export async function listPublicSubsidies(pool) {
  const [schemes] = await pool.query(
    `SELECT id, name, slug, authority, summary, eligibility,
            amount_text AS amountText, official_url AS officialUrl, last_verified_at AS lastVerifiedAt
     FROM subsidy_schemes
     WHERE active = TRUE
     ORDER BY name ASC`,
  )
  if (!schemes.length) return []
  const ids = schemes.map((s) => s.id)
  const [stateRows] = await pool.query(
    `SELECT scheme_id AS schemeId, state_code AS stateCode
     FROM subsidy_states
     WHERE scheme_id IN (?)
     ORDER BY state_code ASC`,
    [ids],
  )
  const statesByScheme = new Map()
  for (const row of stateRows) {
    const arr = statesByScheme.get(row.schemeId) || []
    arr.push(row.stateCode)
    statesByScheme.set(row.schemeId, arr)
  }
  return schemes.map((s) => ({
    ...s,
    stateCodes: statesByScheme.get(s.id) || [],
    disclaimer:
      'Final eligibility depends on current official government rules and customer circumstances. AminoWeb does not guarantee subsidy approval.',
  }))
}
