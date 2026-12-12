import { getDashboardSchemaCapabilities } from '../dashboards/dashboard.sql.js'
import { deriveParentFulfilmentStatus } from '../orders/fulfilment-state-machine.js'

export async function getAdminDashboardData(pool) {
  const [[userStats]] = await pool.query(
    `SELECT
       SUM(CASE WHEN role = 'buyer' THEN 1 ELSE 0 END) AS totalCustomers,
       SUM(CASE WHEN role = 'buyer' AND status = 'active' THEN 1 ELSE 0 END) AS activeCustomers
     FROM users`,
  )

  const [[sellerStats]] = await pool.query(
    `SELECT
       COUNT(*) AS totalSellers,
       SUM(CASE WHEN kyc_status = 'approved' THEN 1 ELSE 0 END) AS approvedSellers,
       SUM(CASE WHEN kyc_status IN ('submitted', 'under_review', 'needs_info') THEN 1 ELSE 0 END) AS awaitingReviewSellers
     FROM seller_profiles`,
  )

  const [[productStats]] = await pool.query(
    `SELECT
       COUNT(*) AS totalProducts,
       SUM(CASE WHEN status = 'pending_review' THEN 1 ELSE 0 END) AS pendingModerationProducts,
       SUM(CASE WHEN status = 'approved' AND published_at IS NOT NULL THEN 1 ELSE 0 END) AS publishedProducts
     FROM products`,
  )

  const [[orderStats]] = await pool.query(
    `SELECT
       COUNT(*) AS totalOrders,
       SUM(CASE WHEN payment_state IN ('paid', 'simulated') THEN 1 ELSE 0 END) AS paidOrders,
       COALESCE(SUM(CASE WHEN payment_state IN ('paid', 'simulated') THEN grand_total_paise ELSE 0 END), 0) AS paidOrderGrossPaise
     FROM orders`,
  )

  const [recentSellers] = await pool.query(
    `SELECT sp.id, sp.store_name AS storeName, sp.business_name AS businessName,
            sp.kyc_status AS kycStatus, sp.state_code AS stateCode, sp.created_at AS createdAt
     FROM seller_profiles sp
     ORDER BY sp.created_at DESC
     LIMIT 5`,
  )

  const [pendingSellers] = await pool.query(
    `SELECT sp.id, sp.store_name AS storeName, sp.business_name AS businessName,
            sp.kyc_status AS kycStatus, sp.created_at AS createdAt
     FROM seller_profiles sp
     WHERE sp.kyc_status IN ('draft', 'submitted', 'under_review', 'needs_info')
     ORDER BY sp.updated_at DESC
     LIMIT 5`,
  )

  const [pendingProducts] = await pool.query(
    `SELECT p.id, p.title, p.sku, p.status, sp.store_name AS storeName, p.updated_at AS updatedAt
     FROM products p
     INNER JOIN seller_profiles sp ON sp.id = p.seller_id
     WHERE p.status = 'pending_review'
     ORDER BY p.updated_at DESC
     LIMIT 5`,
  )

  const [recentActivity] = await pool.query(
    `SELECT al.id, al.action, al.entity_type AS entityType, al.entity_id AS entityId,
            al.redacted_metadata AS redactedMetadata, al.created_at AS createdAt,
            u.email AS actorEmail
     FROM audit_logs al
     LEFT JOIN users u ON u.id = al.actor_id
     ORDER BY al.created_at DESC
     LIMIT 8`,
  )

  return {
    metrics: {
      totalCustomers: Number(userStats?.totalCustomers || 0),
      activeCustomers: Number(userStats?.activeCustomers || 0),
      totalSellers: Number(sellerStats?.totalSellers || 0),
      approvedSellers: Number(sellerStats?.approvedSellers || 0),
      awaitingReviewSellers: Number(sellerStats?.awaitingReviewSellers || 0),
      totalProducts: Number(productStats?.totalProducts || 0),
      pendingModerationProducts: Number(productStats?.pendingModerationProducts || 0),
      publishedProducts: Number(productStats?.publishedProducts || 0),
      totalOrders: Number(orderStats?.totalOrders || 0),
      paidOrders: Number(orderStats?.paidOrders || 0),
      paidOrderGrossPaise: Number(orderStats?.paidOrderGrossPaise || 0),
    },
    recentSellers,
    pendingSellers,
    pendingProducts,
    recentActivity,
  }
}

export async function listAdminUsersPaginated(pool, { page, pageSize, q, role, status }) {
  const offset = (page - 1) * pageSize
  const clauses = []
  const params = []

  if (role !== 'all') {
    clauses.push('role = ?')
    params.push(role)
  }
  if (status !== 'all') {
    clauses.push('status = ?')
    params.push(status)
  }
  if (q) {
    clauses.push('(email LIKE ? OR full_name LIKE ?)')
    params.push(`%${q}%`, `%${q}%`)
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM users ${whereSql}`, params)
  const [rows] = await pool.query(
    `SELECT id, email, full_name AS fullName, phone, role, status,
            email_verified_at AS emailVerifiedAt, created_at AS createdAt
     FROM users
     ${whereSql}
     ORDER BY created_at DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  )

  return {
    items: rows,
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function findAdminUserById(executor, userId) {
  const [rows] = await executor.query(
    `SELECT id, email, full_name AS fullName, phone, role, status,
            email_verified_at AS emailVerifiedAt, created_at AS createdAt, updated_at AS updatedAt
     FROM users
     WHERE id = ?
     LIMIT 1`,
    [userId],
  )
  return rows[0] ?? null
}

export async function updateUserStatusTransactional(executor, userId, status) {
  await executor.query(`UPDATE users SET status = ? WHERE id = ?`, [status, userId])
  if (status === 'suspended') {
    await executor.query(`UPDATE sessions SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND revoked_at IS NULL`, [userId])
  }
}

export async function listAdminSellersPaginated(pool, { page, pageSize, q, kycStatus }) {
  const offset = (page - 1) * pageSize
  const clauses = []
  const params = []

  if (kycStatus !== 'all') {
    clauses.push('sp.kyc_status = ?')
    params.push(kycStatus)
  }
  if (q) {
    clauses.push('(sp.store_name LIKE ? OR sp.business_name LIKE ? OR u.email LIKE ?)')
    params.push(`%${q}%`, `%${q}%`, `%${q}%`)
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM seller_profiles sp INNER JOIN users u ON u.id = sp.user_id ${whereSql}`,
    params,
  )
  const [rows] = await pool.query(
    `SELECT sp.id, sp.user_id AS userId, sp.store_name AS storeName, sp.store_slug AS storeSlug,
            sp.business_name AS businessName, sp.business_type AS businessType,
            sp.state_code AS stateCode, sp.kyc_status AS kycStatus, sp.created_at AS createdAt,
            u.email, u.full_name AS ownerName, u.status AS userStatus
     FROM seller_profiles sp
     INNER JOIN users u ON u.id = sp.user_id
     ${whereSql}
     ORDER BY sp.created_at DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  )

  return {
    items: rows,
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function findAdminSellerDetailById(pool, sellerId) {
  const [rows] = await pool.query(
    `SELECT sp.id, sp.user_id AS userId, sp.store_name AS storeName, sp.store_slug AS storeSlug,
            sp.business_name AS businessName, sp.business_type AS businessType, sp.gstin,
            sp.state_code AS stateCode, sp.service_region AS serviceRegion,
            sp.support_email AS supportEmail, sp.support_phone AS supportPhone,
            sp.kyc_status AS kycStatus, sp.kyc_submission_version AS kycSubmissionVersion,
            sp.review_note AS reviewNote, sp.reviewed_at AS reviewedAt,
            sp.created_at AS createdAt, u.email, u.full_name AS ownerName, u.phone AS ownerPhone, u.status AS userStatus
     FROM seller_profiles sp
     INNER JOIN users u ON u.id = sp.user_id
     WHERE sp.id = ?
     LIMIT 1`,
    [sellerId],
  )
  const seller = rows[0]
  if (!seller) return null

  const [documents] = await pool.query(
    `SELECT id, doc_type AS docType, original_filename AS originalFilename,
            mime_type AS mimeType, size_bytes AS sizeBytes, status, review_note AS reviewNote,
            reviewed_at AS reviewedAt, created_at AS createdAt
     FROM seller_documents
     WHERE seller_id = ?
     ORDER BY created_at DESC`,
    [sellerId],
  )

  return { ...seller, documents }
}

export async function findAdminSellerForReviewForUpdate(conn, sellerId) {
  const [rows] = await conn.query(
    `SELECT sp.id, sp.user_id AS userId, sp.store_name AS storeName, sp.business_name AS businessName,
            sp.business_type AS businessType, sp.state_code AS stateCode, sp.service_region AS serviceRegion,
            sp.support_email AS supportEmail, sp.support_phone AS supportPhone,
            sp.kyc_status AS kycStatus, sp.kyc_submission_version AS kycSubmissionVersion, u.status AS userStatus
     FROM seller_profiles sp
     INNER JOIN users u ON u.id = sp.user_id
     WHERE sp.id = ?
     LIMIT 1
     FOR UPDATE`,
    [sellerId],
  )
  return rows[0] ?? null
}

export async function findAdminSellerDocumentForContent(pool, sellerId, documentId) {
  const [rows] = await pool.query(
    `SELECT id, seller_id AS sellerId, doc_type AS docType, object_key AS objectKey, mime_type AS mimeType
     FROM seller_documents
     WHERE id = ? AND seller_id = ?
     LIMIT 1`,
    [documentId, sellerId],
  )
  return rows[0] ?? null
}

export async function updateSellerReviewDecision(conn, { sellerId, kycStatus, adminId, reviewNote }) {
  await conn.query(
    `UPDATE seller_profiles
     SET kyc_status = ?, review_note = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(3)
     WHERE id = ?`,
    [kycStatus, reviewNote ?? null, adminId, sellerId],
  )
  if (kycStatus === 'approved') {
    await conn.query(
      `UPDATE seller_documents
       SET status = 'approved', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(3)
       WHERE seller_id = ? AND status = 'pending'`,
      [adminId, sellerId],
    )
  }
}

export async function listAdminProductsPaginated(pool, { page, pageSize, q, status }) {
  const offset = (page - 1) * pageSize
  const clauses = []
  const params = []

  if (status !== 'all') {
    clauses.push('p.status = ?')
    params.push(status)
  }
  if (q) {
    clauses.push('(p.title LIKE ? OR p.sku LIKE ? OR sp.store_name LIKE ?)')
    params.push(`%${q}%`, `%${q}%`, `%${q}%`)
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM products p INNER JOIN seller_profiles sp ON sp.id = p.seller_id ${whereSql}`,
    params,
  )
  const [rows] = await pool.query(
    `SELECT p.id, p.title, p.sku, p.price_paise AS pricePaise, p.stock_on_hand AS stockOnHand,
            p.status, p.published_at AS publishedAt, p.updated_at AS updatedAt,
            sp.store_name AS storeName, c.name AS categoryName
     FROM products p
     INNER JOIN seller_profiles sp ON sp.id = p.seller_id
     INNER JOIN categories c ON c.id = p.category_id
     ${whereSql}
     ORDER BY p.updated_at DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  )

  return {
    items: rows.map((r) => ({ ...r, isPublished: r.status === 'approved' && Boolean(r.publishedAt) })),
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function listAllCategories(pool) {
  const [rows] = await pool.query(
    `SELECT c.id, c.name, c.slug, c.description, c.sort_order AS sortOrder, c.active,
            (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS productCount
     FROM categories c
     ORDER BY c.sort_order ASC, c.id ASC`,
  )
  return rows.map((r) => ({ ...r, active: Boolean(r.active), productCount: Number(r.productCount || 0) }))
}

export async function insertCategory(pool, { name, slug, description = null, sortOrder = 0, active = true }) {
  const [result] = await pool.query(
    `INSERT INTO categories (name, slug, description, sort_order, active) VALUES (?, ?, ?, ?, ?)`,
    [name, slug, description ?? null, sortOrder, Boolean(active)],
  )
  const [rows] = await pool.query(
    `SELECT id, name, slug, description, sort_order AS sortOrder, active FROM categories WHERE id = ?`,
    [result.insertId],
  )
  return { ...rows[0], active: Boolean(rows[0].active) }
}

export async function patchCategory(pool, categoryId, patch) {
  const [existingRows] = await pool.query(
    `SELECT id, name, slug, description, sort_order AS sortOrder, active FROM categories WHERE id = ? LIMIT 1`,
    [categoryId],
  )
  const existing = existingRows[0]
  if (!existing) return null

  const next = {
    name: patch.name ?? existing.name,
    slug: patch.slug ?? existing.slug,
    description: patch.description !== undefined ? patch.description : existing.description,
    sortOrder: patch.sortOrder ?? existing.sortOrder,
    active: patch.active !== undefined ? Boolean(patch.active) : Boolean(existing.active),
  }

  await pool.query(
    `UPDATE categories SET name = ?, slug = ?, description = ?, sort_order = ?, active = ? WHERE id = ?`,
    [next.name, next.slug, next.description, next.sortOrder, next.active, categoryId],
  )
  return { id: categoryId, ...next }
}

export async function listAllBrands(pool) {
  const [rows] = await pool.query(
    `SELECT b.id, b.name, b.slug, b.active,
            (SELECT COUNT(*) FROM products p WHERE p.brand_id = b.id) AS productCount
     FROM brands b
     ORDER BY b.name ASC`,
  )
  return rows.map((r) => ({ ...r, active: Boolean(r.active), productCount: Number(r.productCount || 0) }))
}

export async function insertBrand(pool, { name, slug, active = true }) {
  const [result] = await pool.query(`INSERT INTO brands (name, slug, active) VALUES (?, ?, ?)`, [name, slug, Boolean(active)])
  const [rows] = await pool.query(`SELECT id, name, slug, active FROM brands WHERE id = ?`, [result.insertId])
  return { ...rows[0], active: Boolean(rows[0].active) }
}

export async function patchBrand(pool, brandId, patch) {
  const [existingRows] = await pool.query(`SELECT id, name, slug, active FROM brands WHERE id = ? LIMIT 1`, [brandId])
  const existing = existingRows[0]
  if (!existing) return null

  const next = {
    name: patch.name ?? existing.name,
    slug: patch.slug ?? existing.slug,
    active: patch.active !== undefined ? Boolean(patch.active) : Boolean(existing.active),
  }
  await pool.query(`UPDATE brands SET name = ?, slug = ?, active = ? WHERE id = ?`, [next.name, next.slug, next.active, brandId])
  return { id: brandId, ...next }
}

export async function listAdminOrdersPaginated(pool, { page, pageSize }) {
  const offset = (page - 1) * pageSize
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM orders`)
  const [rows] = await pool.query(
    `SELECT o.id, o.order_no AS orderNo, o.grand_total_paise AS grandTotalPaise,
            o.currency, o.payment_state AS paymentState, o.created_at AS createdAt,
            u.email AS buyerEmail, u.full_name AS buyerName,
            (SELECT COUNT(*) FROM seller_orders so WHERE so.order_id = o.id) AS sellerOrderCount
     FROM orders o
     INNER JOIN users u ON u.id = o.buyer_id
     ORDER BY o.created_at DESC
     LIMIT ? OFFSET ?`,
    [pageSize, offset],
  )
  return {
    items: rows.map((r) => ({ ...r, sellerOrderCount: Number(r.sellerOrderCount || 0) })),
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function findAdminOrderDetailById(pool, orderId) {
  const [rows] = await pool.query(
    `SELECT o.id, o.order_no AS orderNo, o.grand_total_paise AS grandTotalPaise, o.item_subtotal_paise AS itemSubtotalPaise,
            o.shipping_total_paise AS shippingTotalPaise, o.address_snapshot AS addressSnapshot,
            o.payment_state AS paymentState, o.created_at AS createdAt,
            u.email AS buyerEmail, u.full_name AS buyerName
     FROM orders o
     INNER JOIN users u ON u.id = o.buyer_id
     WHERE o.id = ?
     LIMIT 1`,
    [orderId],
  )
  const order = rows[0]
  if (!order) return null

  const [sellerOrders] = await pool.query(
    `SELECT so.id, so.suborder_no AS suborderNo, so.status, so.item_subtotal_paise AS itemSubtotalPaise,
            so.commission_bps AS commissionBps, so.commission_paise AS commissionPaise, so.seller_earning_paise AS sellerEarningPaise,
            sp.store_name AS storeName, sh.courier, sh.tracking_number AS trackingNumber
     FROM seller_orders so
     INNER JOIN seller_profiles sp ON sp.id = so.seller_id
     LEFT JOIN shipments sh ON sh.seller_order_id = so.id
     WHERE so.order_id = ?
     ORDER BY so.id ASC`,
    [orderId],
  )

  const [reservations] = await pool.query(
    `SELECT product_id AS productId, quantity, status, expires_at AS expiresAt
     FROM inventory_reservations
     WHERE order_id = ?
     ORDER BY id ASC`,
    [orderId],
  )

  const caps = await getDashboardSchemaCapabilities(pool)
  const sellerOrderIds = sellerOrders.map((so) => so.id)
  let eventsBySellerOrder = new Map()
  if (caps.hasSellerOrderEvents && sellerOrderIds.length > 0) {
    const ph = sellerOrderIds.map(() => '?').join(', ')
    const [evRows] = await pool.query(
      `SELECT id, seller_order_id AS sellerOrderId, actor_role AS actorRole,
              from_status AS fromStatus, to_status AS toStatus, note, created_at AS createdAt
       FROM seller_order_events
       WHERE seller_order_id IN (${ph})
       ORDER BY created_at ASC, id ASC`,
      sellerOrderIds,
    )
    eventsBySellerOrder = evRows.reduce((map, ev) => {
      const list = map.get(ev.sellerOrderId) || []
      list.push(ev)
      map.set(ev.sellerOrderId, list)
      return map
    }, new Map())
  }

  let refundObligations = []
  if (caps.hasRefundObligations) {
    const [roRows] = await pool.query(
      `SELECT id, seller_order_id AS sellerOrderId, amount_paise AS amountPaise, reason, status, created_at AS createdAt
       FROM seller_order_refund_obligations
       WHERE order_id = ?
       ORDER BY id ASC`,
      [orderId],
    )
    refundObligations = roRows
  }

  let paymentExceptions = []
  if (caps.hasPaymentExceptions) {
    const [peRows] = await pool.query(
      `SELECT id, type, status, resolution_note AS resolutionNote, created_at AS createdAt
       FROM payment_exceptions
       WHERE order_id = ?
       ORDER BY id ASC`,
      [orderId],
    )
    paymentExceptions = peRows
  }

  const rawSnap = typeof order.addressSnapshot === 'string' ? JSON.parse(order.addressSnapshot) : order.addressSnapshot || {}
  const { previewToken: _omitPreview, ...safeAddressSnapshot } = rawSnap

  return {
    ...order,
    fulfilmentStatus: deriveParentFulfilmentStatus(sellerOrders.map((so) => so.status)),
    addressSnapshot: safeAddressSnapshot,
    sellerOrders: sellerOrders.map((so) => ({
      ...so,
      events: eventsBySellerOrder.get(so.id) || [],
    })),
    reservations,
    refundObligations,
    paymentExceptions,
  }
}

export async function listSubsidySchemes(pool) {
  const [schemes] = await pool.query(
    `SELECT id, name, slug, authority, summary, eligibility, amount_text AS amountText,
            official_url AS officialUrl, last_verified_at AS lastVerifiedAt, active, updated_at AS updatedAt
     FROM subsidy_schemes
     ORDER BY updated_at DESC`,
  )
  const [states] = await pool.query(`SELECT scheme_id AS schemeId, state_code AS stateCode FROM subsidy_states ORDER BY state_code ASC`)
  const stateMap = states.reduce((acc, row) => {
    const arr = acc.get(row.schemeId) || []
    arr.push(row.stateCode)
    acc.set(row.schemeId, arr)
    return acc
  }, new Map())

  return schemes.map((s) => ({
    ...s,
    active: Boolean(s.active),
    stateCodes: stateMap.get(s.id) || [],
  }))
}

export async function insertSubsidyScheme(executor, input) {
  const [res] = await executor.query(
    `INSERT INTO subsidy_schemes (name, slug, authority, summary, eligibility, amount_text, official_url, last_verified_at, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.name,
      input.slug,
      input.authority,
      input.summary,
      input.eligibility,
      input.amountText,
      input.officialUrl,
      new Date(input.lastVerifiedAt),
      Boolean(input.active),
    ],
  )
  for (const code of input.stateCodes) {
    await executor.query(`INSERT INTO subsidy_states (scheme_id, state_code) VALUES (?, ?)`, [res.insertId, code])
  }
  return res.insertId
}

export async function patchSubsidyScheme(executor, schemeId, patch) {
  const [rows] = await executor.query(
    `SELECT id, name, slug, authority, summary, eligibility, amount_text AS amountText,
            official_url AS officialUrl, last_verified_at AS lastVerifiedAt, active
     FROM subsidy_schemes WHERE id = ? LIMIT 1`,
    [schemeId],
  )
  const existing = rows[0]
  if (!existing) return null

  await executor.query(
    `UPDATE subsidy_schemes
     SET name = ?, slug = ?, authority = ?, summary = ?, eligibility = ?, amount_text = ?, official_url = ?, last_verified_at = ?, active = ?
     WHERE id = ?`,
    [
      patch.name ?? existing.name,
      patch.slug ?? existing.slug,
      patch.authority ?? existing.authority,
      patch.summary ?? existing.summary,
      patch.eligibility ?? existing.eligibility,
      patch.amountText ?? existing.amountText,
      patch.officialUrl ?? existing.officialUrl,
      patch.lastVerifiedAt ? new Date(patch.lastVerifiedAt) : existing.lastVerifiedAt,
      patch.active !== undefined ? Boolean(patch.active) : Boolean(existing.active),
      schemeId,
    ],
  )

  if (patch.stateCodes !== undefined) {
    await executor.query(`DELETE FROM subsidy_states WHERE scheme_id = ?`, [schemeId])
    for (const code of patch.stateCodes) {
      await executor.query(`INSERT INTO subsidy_states (scheme_id, state_code) VALUES (?, ?)`, [schemeId, code])
    }
  }
  return schemeId
}

export async function listAdminPaymentsPaginated(pool, { page, pageSize }) {
  const offset = (page - 1) * pageSize
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM payments`)
  const [rows] = await pool.query(
    `SELECT p.id, p.order_id AS orderId, o.order_no AS orderNo, o.payment_state AS orderPaymentState, p.provider,
            p.provider_order_id AS providerOrderId, p.provider_payment_id AS providerPaymentId,
            p.amount_paise AS amountPaise, p.currency, p.status, p.captured_at AS capturedAt, p.created_at AS createdAt
     FROM payments p
     INNER JOIN orders o ON o.id = p.order_id
     ORDER BY p.created_at DESC
     LIMIT ? OFFSET ?`,
    [pageSize, offset],
  )
  return {
    items: rows.map((r) => ({ ...r, isTestMode: r.status === 'simulated' || r.provider === 'razorpay' })),
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function listAdminAuditLogsPaginated(pool, { page, pageSize, action, from, to }) {
  const offset = (page - 1) * pageSize
  const clauses = []
  const params = []

  if (action) {
    clauses.push('al.action LIKE ?')
    params.push(`%${action}%`)
  }
  if (from) {
    clauses.push('al.created_at >= ?')
    params.push(new Date(from))
  }
  if (to) {
    clauses.push('al.created_at <= ?')
    params.push(new Date(to))
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM audit_logs al ${whereSql}`, params)
  const [rows] = await pool.query(
    `SELECT al.id, al.actor_id AS actorId, u.email AS actorEmail, al.action,
            al.entity_type AS entityType, al.entity_id AS entityId,
            al.redacted_metadata AS redactedMetadata, al.created_at AS createdAt
     FROM audit_logs al
     LEFT JOIN users u ON u.id = al.actor_id
     ${whereSql}
     ORDER BY al.created_at DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  )
  return {
    items: rows,
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function getAdminSettingsMap(pool) {
  const [rows] = await pool.query(
    `SELECT setting_key AS settingKey, setting_value AS settingValue, updated_at AS updatedAt
     FROM settings
     WHERE setting_key IN ('default_commission_bps')`,
  )
  const row = rows[0]
  let val = 800
  if (row) {
    const parsed = typeof row.settingValue === 'string' ? JSON.parse(row.settingValue) : row.settingValue
    if (Number.isInteger(parsed?.value)) val = parsed.value
  }
  return {
    defaultCommissionBps: val,
    updatedAt: row?.updatedAt ?? null,
    note: 'Demo commission rate in integer basis points (0–10000). Updates apply to future demo calculations only.',
  }
}

export async function upsertAdminCommissionSetting(pool, actorId, defaultCommissionBps) {
  await pool.query(
    `INSERT INTO settings (setting_key, setting_value, updated_by)
     VALUES ('default_commission_bps', ?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
    [JSON.stringify({ value: defaultCommissionBps }), actorId],
  )
}
