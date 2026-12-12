import { deriveParentFulfilmentStatus } from '../orders/fulfilment-state-machine.js'
import {
  ELIGIBLE_PAID_SUBORDER_WHERE,
  IST_RANGE_START_EXPR,
  PAID_AT_EXPR,
  PAID_AT_IST_DATE_EXPR,
  SUBORDER_GMV_EXPR,
  fillIstDailySeries,
  getDashboardSchemaCapabilities,
} from './dashboard.sql.js'

export const LOW_STOCK_THRESHOLD = 5
export const REFUND_SCHEMA_UNAVAILABLE_REASON =
  'Refund-adjusted financial metrics are unavailable until migrations 010–011 (seller_order_refund_obligations) are applied.'

export async function findSellerProfileIdByUserId(pool, userId) {
  const [rows] = await pool.query(`SELECT id FROM seller_profiles WHERE user_id = ? LIMIT 1`, [userId])
  return rows[0]?.id ? Number(rows[0].id) : null
}

// ---------------------------------------------------------------------------
// Admin Dashboard Queries (SQL aggregates only, schema-capability aware)
// ---------------------------------------------------------------------------

export async function getAdminSummary(pool, { days }) {
  const lookbackDays = days - 1
  const caps = await getDashboardSchemaCapabilities(pool)

  let gmvPaise = null
  let commissionEarnedPaise = null
  let ordersCount = 0

  if (caps.hasRefundObligations) {
    const [[gmvRow]] = await pool.query(
      `SELECT
         COALESCE(SUM(${SUBORDER_GMV_EXPR}), 0) AS gmvPaise,
         COUNT(DISTINCT o.id) AS ordersCount,
         COALESCE(SUM(so.commission_paise), 0) AS commissionEarnedPaise
       FROM seller_orders so
       INNER JOIN orders o ON o.id = so.order_id
       WHERE ${ELIGIBLE_PAID_SUBORDER_WHERE}
         AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}`,
      [lookbackDays],
    )
    gmvPaise = Number(gmvRow?.gmvPaise || 0)
    commissionEarnedPaise = Number(gmvRow?.commissionEarnedPaise || 0)
    ordersCount = Number(gmvRow?.ordersCount || 0)
  } else {
    const [[ordRow]] = await pool.query(
      `SELECT COUNT(DISTINCT o.id) AS ordersCount
       FROM seller_orders so
       INNER JOIN orders o ON o.id = so.order_id
       WHERE o.payment_state = 'paid'
         AND so.status <> 'cancelled'
         AND so.status <> 'awaiting_payment'
         AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}`,
      [lookbackDays],
    )
    ordersCount = Number(ordRow?.ordersCount || 0)
  }

  const [[sellerRow]] = await pool.query(
    `SELECT COUNT(*) AS activeSellers
     FROM seller_profiles sp
     INNER JOIN users u ON u.id = sp.user_id
     WHERE u.role = 'seller' AND u.status = 'active' AND sp.kyc_status = 'approved'`,
  )

  const [[customerRow]] = await pool.query(
    `SELECT COUNT(*) AS activeCustomers
     FROM users
     WHERE role = 'buyer' AND status = 'active'`,
  )

  const [[productRow]] = await pool.query(
    `SELECT COUNT(*) AS productsLive
     FROM products p
     INNER JOIN seller_profiles sp ON sp.id = p.seller_id
     INNER JOIN users u ON u.id = sp.user_id
     WHERE p.status = 'approved'
       AND p.published_at IS NOT NULL
       AND sp.kyc_status = 'approved'
       AND u.status = 'active'`,
  )

  return {
    financialMetricsAvailable: caps.hasRefundObligations,
    financialUnavailableReason: caps.hasRefundObligations ? null : REFUND_SCHEMA_UNAVAILABLE_REASON,
    gmvPaise,
    ordersCount,
    commissionEarnedPaise,
    activeSellers: Number(sellerRow?.activeSellers || 0),
    activeCustomers: Number(customerRow?.activeCustomers || 0),
    productsLive: Number(productRow?.productsLive || 0),
  }
}

export async function getAdminSalesSeries(pool, { days }) {
  const caps = await getDashboardSchemaCapabilities(pool)
  if (!caps.hasRefundObligations) {
    return {
      available: false,
      unavailableReason: REFUND_SCHEMA_UNAVAILABLE_REASON,
      series: [],
    }
  }

  const lookbackDays = days - 1
  const [rows] = await pool.query(
    `SELECT
       ${PAID_AT_IST_DATE_EXPR} AS date,
       COUNT(DISTINCT o.id) AS ordersCount,
       COALESCE(SUM(${SUBORDER_GMV_EXPR}), 0) AS gmvPaise,
       COALESCE(SUM(so.commission_paise), 0) AS commissionPaise
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     WHERE ${ELIGIBLE_PAID_SUBORDER_WHERE}
       AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}
     GROUP BY date
     ORDER BY date ASC`,
    [lookbackDays],
  )

  return {
    available: true,
    unavailableReason: null,
    series: fillIstDailySeries(
      rows,
      days,
      (date) => ({ date, ordersCount: 0, gmvPaise: 0, commissionPaise: 0 }),
      (row) => ({
        date: String(row.date),
        ordersCount: Number(row.ordersCount || 0),
        gmvPaise: Number(row.gmvPaise || 0),
        commissionPaise: Number(row.commissionPaise || 0),
      }),
    ),
  }
}

export async function getAdminOrdersByStatus(pool, { days }) {
  const lookbackDays = days - 1
  const [orderRows] = await pool.query(
    `SELECT o.payment_state AS status, COUNT(*) AS count
     FROM orders o
     WHERE o.created_at >= ${IST_RANGE_START_EXPR}
     GROUP BY o.payment_state`,
    [lookbackDays],
  )

  const [suborderRows] = await pool.query(
    `SELECT so.status, COUNT(*) AS count
     FROM seller_orders so
     WHERE so.created_at >= ${IST_RANGE_START_EXPR}
     GROUP BY so.status`,
    [lookbackDays],
  )

  return {
    ordersByPaymentState: orderRows.map((r) => ({ status: r.status, count: Number(r.count || 0) })),
    subordersByStatus: suborderRows.map((r) => ({ status: r.status, count: Number(r.count || 0) })),
  }
}

export async function getAdminTopSellers(pool, { days, limit }) {
  const caps = await getDashboardSchemaCapabilities(pool)
  if (!caps.hasRefundObligations) {
    return {
      available: false,
      unavailableReason: REFUND_SCHEMA_UNAVAILABLE_REASON,
      sellers: [],
    }
  }

  const lookbackDays = days - 1
  const [rows] = await pool.query(
    `SELECT
       sp.id AS sellerId,
       sp.store_name AS storeName,
       COUNT(DISTINCT so.id) AS subordersCount,
       COALESCE(SUM(${SUBORDER_GMV_EXPR}), 0) AS gmvPaise,
       COALESCE(SUM(so.commission_paise), 0) AS commissionPaise
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     INNER JOIN seller_profiles sp ON sp.id = so.seller_id
     WHERE ${ELIGIBLE_PAID_SUBORDER_WHERE}
       AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}
     GROUP BY sp.id, sp.store_name
     ORDER BY gmvPaise DESC, sp.id ASC
     LIMIT ?`,
    [lookbackDays, limit],
  )

  return {
    available: true,
    unavailableReason: null,
    sellers: rows.map((r) => ({
      sellerId: Number(r.sellerId),
      storeName: r.storeName,
      subordersCount: Number(r.subordersCount || 0),
      gmvPaise: Number(r.gmvPaise || 0),
      commissionPaise: Number(r.commissionPaise || 0),
    })),
  }
}

export async function getAdminTopCategories(pool, { days, limit }) {
  const caps = await getDashboardSchemaCapabilities(pool)
  if (!caps.hasRefundObligations) {
    return {
      available: false,
      unavailableReason: REFUND_SCHEMA_UNAVAILABLE_REASON,
      categories: [],
    }
  }

  const lookbackDays = days - 1
  const [rows] = await pool.query(
    `SELECT
       c.id AS categoryId,
       c.name AS categoryName,
       COALESCE(SUM(oi.quantity), 0) AS unitsSold,
       COALESCE(SUM(oi.line_total_paise), 0) AS revenuePaise
     FROM order_items oi
     INNER JOIN seller_orders so ON so.id = oi.seller_order_id
     INNER JOIN orders o ON o.id = so.order_id
     INNER JOIN products p ON p.id = oi.product_id
     INNER JOIN categories c ON c.id = p.category_id
     WHERE ${ELIGIBLE_PAID_SUBORDER_WHERE}
       AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}
     GROUP BY c.id, c.name
     ORDER BY revenuePaise DESC, c.id ASC
     LIMIT ?`,
    [lookbackDays, limit],
  )

  return {
    available: true,
    unavailableReason: null,
    categories: rows.map((r) => ({
      categoryId: Number(r.categoryId),
      categoryName: r.categoryName,
      unitsSold: Number(r.unitsSold || 0),
      revenuePaise: Number(r.revenuePaise || 0),
    })),
  }
}

export async function getAdminPendingActions(pool, { slaHours }) {
  const caps = await getDashboardSchemaCapabilities(pool)

  const [[kycRow]] = await pool.query(
    `SELECT COUNT(*) AS count FROM seller_profiles WHERE kyc_status IN ('submitted', 'under_review')`,
  )
  const [[productRow]] = await pool.query(
    `SELECT COUNT(*) AS count FROM products WHERE status = 'pending_review'`,
  )
  const [[catReqRow]] = await pool.query(
    `SELECT COUNT(*) AS count FROM seller_category_requests WHERE status = 'pending'`,
  )

  let openPaymentExceptions = null
  if (caps.hasPaymentExceptions) {
    const [[payExcRow]] = await pool.query(
      `SELECT COUNT(*) AS count FROM payment_exceptions WHERE status = 'open'`,
    )
    openPaymentExceptions = Number(payExcRow?.count || 0)
  }

  const overdueSql = caps.hasSlaFlaggedAt
    ? `SELECT COUNT(*) AS count
       FROM seller_orders
       WHERE status = 'placed'
         AND (sla_flagged_at IS NOT NULL OR updated_at <= DATE_SUB(NOW(3), INTERVAL ? HOUR))`
    : `SELECT COUNT(*) AS count
       FROM seller_orders
       WHERE status = 'placed'
         AND updated_at <= DATE_SUB(NOW(3), INTERVAL ? HOUR)`
  const [[overdueRow]] = await pool.query(overdueSql, [slaHours])

  let pendingRefundObligations = null
  if (caps.hasRefundObligations) {
    const [[refundRow]] = await pool.query(
      `SELECT COUNT(*) AS count FROM seller_order_refund_obligations WHERE status = 'pending'`,
    )
    pendingRefundObligations = Number(refundRow?.count || 0)
  }

  return {
    pendingKyc: Number(kycRow?.count || 0),
    pendingProductModeration: Number(productRow?.count || 0),
    pendingCategoryRequests: Number(catReqRow?.count || 0),
    openPaymentExceptions,
    overdueUnacceptedSuborders: Number(overdueRow?.count || 0),
    pendingRefundObligations,
    capabilities: {
      paymentExceptionsAvailable: caps.hasPaymentExceptions,
      refundObligationsAvailable: caps.hasRefundObligations,
      slaFlagColumnAvailable: caps.hasSlaFlaggedAt,
    },
  }
}

export async function getAdminRecentActivity(pool, { limit }) {
  const [rows] = await pool.query(
    `SELECT al.action, al.entity_type AS entityType,
            COALESCE(u.role, 'system') AS actorRole,
            al.created_at AS createdAt
     FROM audit_logs al
     LEFT JOIN users u ON u.id = al.actor_id
     ORDER BY al.created_at DESC
     LIMIT ?`,
    [limit],
  )
  return rows
}

// ---------------------------------------------------------------------------
// Seller Dashboard Queries (Strictly scoped to sellerId)
// ---------------------------------------------------------------------------

export async function getSellerSummary(pool, { sellerId, days }) {
  const lookbackDays = days - 1
  const caps = await getDashboardSchemaCapabilities(pool)

  let gmvPaise = null
  let pendingEarningsPaise = null
  let deliveredEarningsPaise = null
  let ordersCount = 0

  if (caps.hasRefundObligations) {
    const [[salesRow]] = await pool.query(
      `SELECT
         COALESCE(SUM(${SUBORDER_GMV_EXPR}), 0) AS gmvPaise,
         COUNT(DISTINCT so.id) AS ordersCount,
         COALESCE(SUM(CASE WHEN so.status IN ('placed', 'accepted', 'packed', 'shipped') THEN so.seller_earning_paise ELSE 0 END), 0) AS pendingEarningsPaise,
         COALESCE(SUM(CASE WHEN so.status IN ('delivered', 'completed') THEN so.seller_earning_paise ELSE 0 END), 0) AS deliveredEarningsPaise
       FROM seller_orders so
       INNER JOIN orders o ON o.id = so.order_id
       WHERE so.seller_id = ?
         AND ${ELIGIBLE_PAID_SUBORDER_WHERE}
         AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}`,
      [sellerId, lookbackDays],
    )
    gmvPaise = Number(salesRow?.gmvPaise || 0)
    pendingEarningsPaise = Number(salesRow?.pendingEarningsPaise || 0)
    deliveredEarningsPaise = Number(salesRow?.deliveredEarningsPaise || 0)
    ordersCount = Number(salesRow?.ordersCount || 0)
  } else {
    const [[ordRow]] = await pool.query(
      `SELECT COUNT(DISTINCT so.id) AS ordersCount
       FROM seller_orders so
       INNER JOIN orders o ON o.id = so.order_id
       WHERE so.seller_id = ?
         AND o.payment_state = 'paid'
         AND so.status <> 'cancelled'
         AND so.status <> 'awaiting_payment'
         AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}`,
      [sellerId, lookbackDays],
    )
    ordersCount = Number(ordRow?.ordersCount || 0)
  }

  const [[acceptRow]] = await pool.query(
    `SELECT COUNT(*) AS ordersToAccept
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     WHERE so.seller_id = ?
       AND o.payment_state = 'paid'
       AND so.status = 'placed'`,
    [sellerId],
  )

  const [[prodRow]] = await pool.query(
    `SELECT
       SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft,
       SUM(CASE WHEN status = 'pending_review' THEN 1 ELSE 0 END) AS pendingReview,
       SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
       SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
       SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived,
       SUM(CASE WHEN status = 'approved' AND published_at IS NOT NULL THEN 1 ELSE 0 END) AS published,
       SUM(CASE WHEN status <> 'archived' AND (CAST(stock_on_hand AS SIGNED) - CAST(reserved_qty AS SIGNED)) <= ? THEN 1 ELSE 0 END) AS lowStockCount
     FROM products
     WHERE seller_id = ?`,
    [LOW_STOCK_THRESHOLD, sellerId],
  )

  return {
    financialMetricsAvailable: caps.hasRefundObligations,
    financialUnavailableReason: caps.hasRefundObligations ? null : REFUND_SCHEMA_UNAVAILABLE_REASON,
    gmvPaise,
    salesPaise: gmvPaise,
    ordersCount,
    ordersToAccept: Number(acceptRow?.ordersToAccept || 0),
    pendingEarningsPaise,
    deliveredEarningsPaise,
    lowStockCount: Number(prodRow?.lowStockCount || 0),
    productsByStatus: {
      draft: Number(prodRow?.draft || 0),
      pendingReview: Number(prodRow?.pendingReview || 0),
      approved: Number(prodRow?.approved || 0),
      rejected: Number(prodRow?.rejected || 0),
      archived: Number(prodRow?.archived || 0),
      published: Number(prodRow?.published || 0),
    },
  }
}

export async function getSellerSalesSeries(pool, { sellerId, days }) {
  const caps = await getDashboardSchemaCapabilities(pool)
  if (!caps.hasRefundObligations) {
    return {
      available: false,
      unavailableReason: REFUND_SCHEMA_UNAVAILABLE_REASON,
      series: [],
    }
  }

  const lookbackDays = days - 1
  const [rows] = await pool.query(
    `SELECT
       ${PAID_AT_IST_DATE_EXPR} AS date,
       COUNT(DISTINCT so.id) AS ordersCount,
       COALESCE(SUM(${SUBORDER_GMV_EXPR}), 0) AS gmvPaise,
       COALESCE(SUM(so.seller_earning_paise), 0) AS earningsPaise
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     WHERE so.seller_id = ?
       AND ${ELIGIBLE_PAID_SUBORDER_WHERE}
       AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}
     GROUP BY date
     ORDER BY date ASC`,
    [sellerId, lookbackDays],
  )

  return {
    available: true,
    unavailableReason: null,
    series: fillIstDailySeries(
      rows,
      days,
      (date) => ({ date, ordersCount: 0, gmvPaise: 0, earningsPaise: 0 }),
      (row) => ({
        date: String(row.date),
        ordersCount: Number(row.ordersCount || 0),
        gmvPaise: Number(row.gmvPaise || 0),
        earningsPaise: Number(row.earningsPaise || 0),
      }),
    ),
  }
}

export async function getSellerBestProducts(pool, { sellerId, days, limit }) {
  const caps = await getDashboardSchemaCapabilities(pool)
  if (!caps.hasRefundObligations) {
    return {
      available: false,
      unavailableReason: REFUND_SCHEMA_UNAVAILABLE_REASON,
      products: [],
    }
  }

  const lookbackDays = days - 1
  const [rows] = await pool.query(
    `SELECT
       p.id AS productId,
       p.title,
       p.sku,
       COALESCE(SUM(oi.quantity), 0) AS unitsSold,
       COALESCE(SUM(oi.line_total_paise), 0) AS revenuePaise
     FROM order_items oi
     INNER JOIN seller_orders so ON so.id = oi.seller_order_id
     INNER JOIN orders o ON o.id = so.order_id
     INNER JOIN products p ON p.id = oi.product_id
     WHERE so.seller_id = ?
       AND ${ELIGIBLE_PAID_SUBORDER_WHERE}
       AND ${PAID_AT_EXPR} >= ${IST_RANGE_START_EXPR}
     GROUP BY p.id, p.title, p.sku
     ORDER BY revenuePaise DESC, unitsSold DESC, p.id ASC
     LIMIT ?`,
    [sellerId, lookbackDays, limit],
  )

  return {
    available: true,
    unavailableReason: null,
    products: rows.map((r) => ({
      productId: Number(r.productId),
      title: r.title,
      sku: r.sku,
      unitsSold: Number(r.unitsSold || 0),
      revenuePaise: Number(r.revenuePaise || 0),
    })),
  }
}

export async function getSellerLowStockList(pool, { sellerId, limit }) {
  const [rows] = await pool.query(
    `SELECT
       id AS productId,
       title,
       sku,
       status,
       stock_on_hand AS stockOnHand,
       reserved_qty AS reservedQty,
       (CAST(stock_on_hand AS SIGNED) - CAST(reserved_qty AS SIGNED)) AS availableQty
     FROM products
     WHERE seller_id = ?
       AND status <> 'archived'
       AND (CAST(stock_on_hand AS SIGNED) - CAST(reserved_qty AS SIGNED)) <= ?
     ORDER BY availableQty ASC, id ASC
     LIMIT ?`,
    [sellerId, LOW_STOCK_THRESHOLD, limit],
  )

  return rows.map((r) => ({
    productId: Number(r.productId),
    title: r.title,
    sku: r.sku,
    status: r.status,
    stockOnHand: Number(r.stockOnHand || 0),
    reservedQty: Number(r.reservedQty || 0),
    availableQty: Number(r.availableQty || 0),
  }))
}

export async function getSellerRecentOrders(pool, { sellerId, limit }) {
  const [rows] = await pool.query(
    `SELECT
       so.id,
       so.suborder_no AS suborderNo,
       o.order_no AS orderNo,
       so.status,
       o.payment_state AS paymentState,
       ${SUBORDER_GMV_EXPR} AS gmvPaise,
       so.seller_earning_paise AS sellerEarningPaise,
       so.created_at AS createdAt
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     WHERE so.seller_id = ?
     ORDER BY so.created_at DESC, so.id DESC
     LIMIT ?`,
    [sellerId, limit],
  )

  return rows.map((r) => ({
    id: Number(r.id),
    suborderNo: r.suborderNo,
    orderNo: r.orderNo,
    status: r.status,
    paymentState: r.paymentState,
    gmvPaise: Number(r.gmvPaise || 0),
    sellerEarningPaise: Number(r.sellerEarningPaise || 0),
    createdAt: r.createdAt,
  }))
}

// ---------------------------------------------------------------------------
// Buyer Dashboard Queries (Strictly scoped to buyerId)
// ---------------------------------------------------------------------------

export async function getBuyerSummary(pool, { buyerId, days }) {
  const lookbackDays = days - 1
  const [orderRows] = await pool.query(
    `SELECT payment_state AS status, COUNT(*) AS count
     FROM orders
     WHERE buyer_id = ?
       AND created_at >= ${IST_RANGE_START_EXPR}
     GROUP BY payment_state`,
    [buyerId, lookbackDays],
  )

  const [suborderRows] = await pool.query(
    `SELECT so.status, COUNT(*) AS count
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     WHERE o.buyer_id = ?
       AND so.created_at >= ${IST_RANGE_START_EXPR}
     GROUP BY so.status`,
    [buyerId, lookbackDays],
  )

  const [[shipRow]] = await pool.query(
    `SELECT COUNT(*) AS activeShipments
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     WHERE o.buyer_id = ?
       AND o.payment_state = 'paid'
       AND so.status IN ('packed', 'shipped')`,
    [buyerId],
  )

  return {
    ordersByPaymentState: orderRows.map((r) => ({ status: r.status, count: Number(r.count || 0) })),
    subordersByStatus: suborderRows.map((r) => ({ status: r.status, count: Number(r.count || 0) })),
    activeShipments: Number(shipRow?.activeShipments || 0),
  }
}

export async function getBuyerRecentOrders(pool, { buyerId, limit }) {
  const [orders] = await pool.query(
    `SELECT id, order_no AS orderNo, grand_total_paise AS grandTotalPaise,
            currency, payment_state AS paymentState, created_at AS createdAt
     FROM orders
     WHERE buyer_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    [buyerId, limit],
  )

  if (orders.length === 0) return []

  const orderIds = orders.map((o) => o.id)
  const ph = orderIds.map(() => '?').join(', ')
  const [suborders] = await pool.query(
    `SELECT order_id AS orderId, status
     FROM seller_orders
     WHERE order_id IN (${ph})`,
    orderIds,
  )

  const subsByOrder = new Map()
  for (const so of suborders) {
    const arr = subsByOrder.get(so.orderId) || []
    arr.push(so.status)
    subsByOrder.set(so.orderId, arr)
  }

  return orders.map((o) => ({
    ...o,
    grandTotalPaise: Number(o.grandTotalPaise || 0),
    fulfilmentStatus: deriveParentFulfilmentStatus(subsByOrder.get(o.id) || []),
  }))
}
