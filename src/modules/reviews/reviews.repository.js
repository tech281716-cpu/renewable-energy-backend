import { PUBLIC_ELIGIBILITY_SQL, PUBLIC_PRODUCT_JOINS } from '../products/product-eligibility.js'

export async function hasReviewsTable(pool) {
  try {
    const [rows] = await pool.query(
      `SELECT 1 AS ok
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_reviews'
       LIMIT 1`,
    )
    return Array.isArray(rows) && rows.length > 0
  } catch {
    return false
  }
}

export async function findPublicProductIdBySlug(pool, slug) {
  const [rows] = await pool.query(
    `SELECT p.id, p.slug, p.title
     FROM products p
     ${PUBLIC_PRODUCT_JOINS}
     WHERE p.slug = ? AND ${PUBLIC_ELIGIBILITY_SQL}
     LIMIT 1`,
    [slug],
  )
  return rows[0] || null
}

export async function findVisibleProductById(pool, productId) {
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

export async function listPublishedProductReviews(pool, productId) {
  const [[agg]] = await pool.query(
    `SELECT COALESCE(ROUND(AVG(rating), 1), 0) AS avgRating,
            COUNT(*) AS reviewCount,
            SUM(CASE WHEN rating = 5 THEN 1 ELSE 0 END) AS rating5,
            SUM(CASE WHEN rating = 4 THEN 1 ELSE 0 END) AS rating4,
            SUM(CASE WHEN rating = 3 THEN 1 ELSE 0 END) AS rating3,
            SUM(CASE WHEN rating = 2 THEN 1 ELSE 0 END) AS rating2,
            SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END) AS rating1
     FROM product_reviews
     WHERE product_id = ? AND status = 'published'`,
    [productId],
  )

  const [rows] = await pool.query(
    `SELECT pr.id,
            pr.product_id AS productId,
            pr.rating,
            pr.title,
            pr.comment,
            pr.created_at AS createdAt,
            pr.updated_at AS updatedAt,
            u.full_name AS buyerName
     FROM product_reviews pr
     INNER JOIN users u ON u.id = pr.buyer_id
     WHERE pr.product_id = ? AND pr.status = 'published'
     ORDER BY pr.created_at DESC, pr.id DESC
     LIMIT 50`,
    [productId],
  )

  return {
    summary: {
      avgRating: Number(agg?.avgRating || 0),
      reviewCount: Number(agg?.reviewCount || 0),
      distribution: {
        5: Number(agg?.rating5 || 0),
        4: Number(agg?.rating4 || 0),
        3: Number(agg?.rating3 || 0),
        2: Number(agg?.rating2 || 0),
        1: Number(agg?.rating1 || 0),
      },
    },
    items: rows.map((row) => ({
      id: row.id,
      productId: row.productId,
      rating: Number(row.rating),
      title: row.title,
      comment: row.comment,
      buyerName: row.buyerName || 'Verified Buyer',
      verifiedPurchase: true,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  }
}

export async function findVerifiedDeliveredSellerOrderForProduct(pool, buyerId, productId) {
  const [rows] = await pool.query(
    `SELECT so.id AS sellerOrderId
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     INNER JOIN order_items oi ON oi.seller_order_id = so.id
     WHERE o.buyer_id = ?
       AND oi.product_id = ?
       AND so.status IN ('delivered', 'completed')
     ORDER BY so.updated_at DESC, so.id DESC
     LIMIT 1`,
    [buyerId, productId],
  )
  return rows[0] || null
}

export async function findBuyerReviewForProduct(pool, buyerId, productId) {
  const [rows] = await pool.query(
    `SELECT id, product_id AS productId, buyer_id AS buyerId, seller_order_id AS sellerOrderId,
            rating, title, comment, status, moderation_note AS moderationNote,
            created_at AS createdAt, updated_at AS updatedAt
     FROM product_reviews
     WHERE buyer_id = ? AND product_id = ?
     LIMIT 1`,
    [buyerId, productId],
  )
  return rows[0] || null
}

export async function findBuyerReviewById(pool, reviewId, buyerId) {
  const [rows] = await pool.query(
    `SELECT id, product_id AS productId, buyer_id AS buyerId, seller_order_id AS sellerOrderId,
            rating, title, comment, status, moderation_note AS moderationNote,
            created_at AS createdAt, updated_at AS updatedAt
     FROM product_reviews
     WHERE id = ? AND buyer_id = ?
     LIMIT 1`,
    [reviewId, buyerId],
  )
  return rows[0] || null
}

export async function insertProductReview(pool, { productId, buyerId, sellerOrderId, rating, title, comment }) {
  const [result] = await pool.query(
    `INSERT INTO product_reviews (product_id, buyer_id, seller_order_id, rating, title, comment, status)
     VALUES (?, ?, ?, ?, ?, ?, 'published')`,
    [productId, buyerId, sellerOrderId, rating, title, comment],
  )
  return result.insertId
}

export async function updateBuyerProductReview(pool, { reviewId, buyerId, rating, title, comment }) {
  const [result] = await pool.query(
    `UPDATE product_reviews
     SET rating = ?, title = ?, comment = ?
     WHERE id = ? AND buyer_id = ?`,
    [rating, title, comment, reviewId, buyerId],
  )
  return Number(result.affectedRows || 0) > 0
}

export async function listAdminReviews(pool, { status, q, page, pageSize }) {
  const conditions = ['1 = 1']
  const params = []

  if (status && status !== 'all') {
    conditions.push('pr.status = ?')
    params.push(status)
  }

  if (q) {
    const like = `%${String(q).replace(/[\\%_]/g, '\\$&')}%`
    conditions.push(
      `(p.title LIKE ? ESCAPE '\\\\' OR u.full_name LIKE ? ESCAPE '\\\\' OR pr.title LIKE ? ESCAPE '\\\\' OR pr.comment LIKE ? ESCAPE '\\\\')`,
    )
    params.push(like, like, like, like)
  }

  const whereSql = conditions.join(' AND ')
  const offset = (page - 1) * pageSize

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total
     FROM product_reviews pr
     INNER JOIN products p ON p.id = pr.product_id
     INNER JOIN users u ON u.id = pr.buyer_id
     WHERE ${whereSql}`,
    params,
  )

  const [rows] = await pool.query(
    `SELECT pr.id,
            pr.product_id AS productId,
            p.title AS productTitle,
            p.slug AS productSlug,
            pr.buyer_id AS buyerId,
            u.full_name AS buyerName,
            pr.rating,
            pr.title,
            pr.comment,
            pr.status,
            pr.moderation_note AS moderationNote,
            pr.moderated_by AS moderatedBy,
            pr.moderated_at AS moderatedAt,
            pr.created_at AS createdAt,
            pr.updated_at AS updatedAt
     FROM product_reviews pr
     INNER JOIN products p ON p.id = pr.product_id
     INNER JOIN users u ON u.id = pr.buyer_id
     WHERE ${whereSql}
     ORDER BY pr.created_at DESC, pr.id DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  )

  return {
    items: rows.map((row) => ({
      ...row,
      rating: Number(row.rating),
    })),
    pagination: {
      page,
      pageSize,
      total: Number(total || 0),
      totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)),
    },
  }
}

export async function findReviewByIdForAdmin(pool, reviewId) {
  const [rows] = await pool.query(
    `SELECT id, product_id AS productId, buyer_id AS buyerId, status, moderation_note AS moderationNote
     FROM product_reviews
     WHERE id = ?
     LIMIT 1`,
    [reviewId],
  )
  return rows[0] || null
}

export async function moderateReviewById(pool, { reviewId, status, moderationNote, adminUserId }) {
  const [result] = await pool.query(
    `UPDATE product_reviews
     SET status = ?, moderation_note = ?, moderated_by = ?, moderated_at = CURRENT_TIMESTAMP(3)
     WHERE id = ?`,
    [status, moderationNote, adminUserId, reviewId],
  )
  return Number(result.affectedRows || 0) > 0
}
