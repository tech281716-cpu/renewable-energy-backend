import {
  PUBLIC_ELIGIBILITY_SQL,
  PUBLIC_PRODUCT_JOINS,
  evaluateProductPurchaseEligibility,
} from '../products/product-eligibility.js'

export async function hasWishlistsTable(pool) {
  try {
    const [rows] = await pool.query(
      `SELECT 1 AS ok
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'wishlists'
       LIMIT 1`,
    )
    return Array.isArray(rows) && rows.length > 0
  } catch {
    return false
  }
}

export async function findVisibleProductForWishlist(pool, productId) {
  const [rows] = await pool.query(
    `SELECT p.id, p.slug, p.title
     FROM products p
     ${PUBLIC_PRODUCT_JOINS}
     WHERE p.id = ? AND ${PUBLIC_ELIGIBILITY_SQL}
     LIMIT 1`,
    [productId],
  )
  return rows[0] || null
}

export async function insertWishlistItem(pool, buyerId, productId) {
  const [result] = await pool.query(
    `INSERT IGNORE INTO wishlists (buyer_id, product_id)
     VALUES (?, ?)`,
    [buyerId, productId],
  )
  return { inserted: Number(result.affectedRows || 0) > 0 }
}

export async function deleteWishlistItem(pool, buyerId, productId) {
  const [result] = await pool.query(
    `DELETE FROM wishlists
     WHERE buyer_id = ? AND product_id = ?`,
    [buyerId, productId],
  )
  return Number(result.affectedRows || 0) > 0
}

export async function listBuyerWishlistItems(pool, buyerId) {
  const [rows] = await pool.query(
    `SELECT w.id AS wishlistId,
            w.product_id AS productId,
            w.created_at AS addedAt,
            p.slug,
            p.title,
            p.short_summary AS shortSummary,
            p.price_paise AS pricePaise,
            p.stock_on_hand AS stockOnHand,
            p.reserved_qty AS reservedQty,
            p.status AS productStatus,
            p.published_at AS publishedAt,
            p.brand_id AS brandId,
            c.name AS categoryName,
            c.slug AS categorySlug,
            c.active AS categoryActive,
            b.name AS brandName,
            b.active AS brandActive,
            sp.store_name AS storeName,
            sp.kyc_status AS sellerKycStatus,
            u.status AS sellerUserStatus,
            EXISTS (
              SELECT 1 FROM seller_categories sc
              WHERE sc.seller_id = p.seller_id AND sc.category_id = p.category_id AND sc.status = 'approved'
            ) AS sellerCategoryApproved,
            (
              SELECT pi.id
              FROM product_images pi
              WHERE pi.product_id = p.id
              ORDER BY pi.sort_order ASC, pi.id ASC
              LIMIT 1
            ) AS primaryImageId
     FROM wishlists w
     INNER JOIN products p ON p.id = w.product_id
     INNER JOIN categories c ON c.id = p.category_id
     LEFT JOIN brands b ON b.id = p.brand_id
     INNER JOIN seller_profiles sp ON sp.id = p.seller_id
     INNER JOIN users u ON u.id = sp.user_id
     WHERE w.buyer_id = ?
     ORDER BY w.created_at DESC, w.id DESC`,
    [buyerId],
  )

  return rows.map((row) => {
    const eligibility = evaluateProductPurchaseEligibility({
      status: row.productStatus,
      publishedAt: row.publishedAt,
      sellerKycStatus: row.sellerKycStatus,
      sellerUserStatus: row.sellerUserStatus,
      categoryActive: Boolean(row.categoryActive),
      brandId: row.brandId,
      brandActive: row.brandId ? Boolean(row.brandActive) : true,
      sellerCategoryApproved: Boolean(row.sellerCategoryApproved),
      stockOnHand: row.stockOnHand,
      reservedQty: row.reservedQty,
      pricePaise: row.pricePaise,
    })

    const isUnavailable = !eligibility.isVisible
    return {
      id: row.wishlistId,
      productId: row.productId,
      slug: row.slug,
      title: row.title,
      shortSummary: row.shortSummary,
      pricePaise: Number(row.pricePaise),
      categoryName: row.categoryName,
      categorySlug: row.categorySlug,
      brandName: row.brandName || null,
      storeName: row.storeName,
      addedAt: row.addedAt,
      isVisible: eligibility.isVisible,
      isPurchasable: eligibility.isPurchasable,
      availableQty: eligibility.availableQty,
      availability: isUnavailable
        ? { kind: 'unavailable', label: 'Currently unavailable' }
        : eligibility.isPurchasable
          ? { kind: 'in_stock', label: `${eligibility.availableQty} available` }
          : { kind: 'out_of_stock', label: 'Out of stock' },
      primaryImageUrl:
        eligibility.isVisible && row.primaryImageId
          ? `/api/v1/catalog/products/${row.slug}/images/${row.primaryImageId}/content`
          : null,
    }
  })
}
