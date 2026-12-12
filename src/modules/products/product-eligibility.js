/**
 * Authoritative product visibility and purchase eligibility evaluator.
 * Designed for reuse by Phase 10B (public catalogue), cart, and checkout services.
 */
export const PUBLIC_PRODUCT_JOINS = `
  INNER JOIN categories c ON c.id = p.category_id
  LEFT JOIN brands b ON b.id = p.brand_id
  INNER JOIN seller_profiles sp ON sp.id = p.seller_id
  INNER JOIN users u ON u.id = sp.user_id
`

export const PUBLIC_ELIGIBILITY_SQL = `
  p.status = 'approved'
  AND p.published_at IS NOT NULL
  AND sp.kyc_status = 'approved'
  AND u.status = 'active'
  AND c.active = TRUE
  AND (p.brand_id IS NULL OR b.active = TRUE)
  AND EXISTS (
    SELECT 1 FROM seller_categories sc
    WHERE sc.seller_id = p.seller_id
      AND sc.category_id = p.category_id
      AND sc.status = 'approved'
  )
`

export async function getSellerApprovedCategories(executor, sellerId) {
  const [rows] = await executor.query(
    `SELECT c.id, c.parent_id AS parentId, c.name, c.slug, c.description, c.sort_order AS sortOrder,
            sc.approved_at AS approvedAt
     FROM seller_categories sc
     INNER JOIN categories c ON c.id = sc.category_id
     WHERE sc.seller_id = ? AND sc.status = 'approved' AND c.active = TRUE
     ORDER BY c.sort_order ASC, c.name ASC`,
    [sellerId],
  )
  return rows
}

export async function isSellerAllowedCategory(executor, sellerId, categoryId) {
  const [rows] = await executor.query(
    `SELECT sc.id
     FROM seller_categories sc
     INNER JOIN categories c ON c.id = sc.category_id
     WHERE sc.seller_id = ? AND sc.category_id = ? AND sc.status = 'approved' AND c.active = TRUE
     LIMIT 1`,
    [sellerId, categoryId],
  )
  return rows.length > 0
}

export async function requireSellerCategoryPermission(executor, sellerId, categoryId) {
  const allowed = await isSellerAllowedCategory(executor, sellerId, categoryId)
  if (!allowed) {
    const err = new Error('Your seller account is not approved to sell in this category.')
    err.status = 403
    err.code = 'category_not_approved'
    err.publicMessage = 'Your seller account is not approved to sell in this category.'
    throw err
  }
}

export function evaluateProductVisibility(row) {
  if (!row) {
    return { isVisible: false, reasons: ['not_found'] }
  }

  const reasons = []
  if (row.status !== 'approved') reasons.push('not_approved')
  if (!row.publishedAt) reasons.push('not_published')
  if (row.status === 'archived') reasons.push('archived')
  if (row.sellerKycStatus !== 'approved') reasons.push('seller_not_approved')
  if (row.sellerUserStatus !== 'active') reasons.push('seller_inactive')
  if (!row.categoryActive) reasons.push('category_inactive')
  if (row.brandId !== null && row.brandId !== undefined && !row.brandActive) {
    reasons.push('brand_inactive')
  }
  if (!row.sellerCategoryApproved) reasons.push('seller_category_not_approved')

  return {
    isVisible: reasons.length === 0,
    reasons,
  }
}

export function evaluateProductPurchaseEligibility(row) {
  const visibility = evaluateProductVisibility(row)
  const reasons = [...visibility.reasons]

  const stockOnHand = Number(row?.stockOnHand ?? 0)
  const reservedQty = Number(row?.reservedQty ?? 0)
  const availableQty = Math.max(0, stockOnHand - reservedQty)
  const pricePaise = Number(row?.pricePaise ?? 0)

  if (availableQty <= 0) reasons.push('out_of_stock')
  if (!Number.isInteger(pricePaise) || pricePaise <= 0) reasons.push('invalid_price')

  return {
    isVisible: visibility.isVisible,
    isPurchasable: reasons.length === 0,
    availableQty,
    reasons,
  }
}
