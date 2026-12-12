export const PAID_AT_EXPR =
  "COALESCE((SELECT MAX(p.captured_at) FROM payments p WHERE p.order_id = o.id AND p.status = 'paid'), o.created_at)"

export const PAID_AT_IST_DATE_EXPR = `DATE_FORMAT(CONVERT_TZ(${PAID_AT_EXPR}, '+00:00', '+05:30'), '%Y-%m-%d')`

export const IST_RANGE_START_EXPR =
  "CONVERT_TZ(DATE_SUB(DATE(CONVERT_TZ(NOW(3), '+00:00', '+05:30')), INTERVAL ? DAY), '+05:30', '+00:00')"

export const ELIGIBLE_PAID_SUBORDER_WHERE_BASE = `
  o.payment_state = 'paid'
  AND so.status <> 'cancelled'
  AND so.status <> 'awaiting_payment'
`

export const ELIGIBLE_PAID_SUBORDER_WHERE = `
  ${ELIGIBLE_PAID_SUBORDER_WHERE_BASE}
  AND NOT EXISTS (
    SELECT 1
    FROM seller_order_refund_obligations soro
    WHERE soro.seller_order_id = so.id AND soro.status = 'pending'
  )
`

export function buildEligiblePaidSuborderWhere(hasRefundObligations) {
  return hasRefundObligations ? ELIGIBLE_PAID_SUBORDER_WHERE : ELIGIBLE_PAID_SUBORDER_WHERE_BASE
}

let cachedCapabilities = null
let cachedCapabilitiesExpiresAt = 0

export function clearDashboardCapabilityCache() {
  cachedCapabilities = null
  cachedCapabilitiesExpiresAt = 0
}

export async function getDashboardSchemaCapabilities(pool, { ttlMs = 30000 } = {}) {
  const now = Date.now()
  if (ttlMs > 0 && cachedCapabilities && cachedCapabilitiesExpiresAt > now) {
    return cachedCapabilities
  }

  const [tableRows] = await pool.query(
    `SELECT TABLE_NAME AS tableName
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('payment_exceptions', 'seller_order_refund_obligations', 'seller_order_events')`,
  )
  if (!Array.isArray(tableRows)) {
    return {
      hasPaymentExceptions: false,
      hasRefundObligations: false,
      hasSellerOrderEvents: false,
      hasSlaFlaggedAt: false,
    }
  }
  const tableSet = new Set(tableRows.map((r) => String(r.tableName)))

  const [colRows] = await pool.query(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'seller_orders'
       AND COLUMN_NAME = 'sla_flagged_at'`,
  )

  const caps = {
    hasPaymentExceptions: tableSet.has('payment_exceptions'),
    hasRefundObligations: tableSet.has('seller_order_refund_obligations'),
    hasSellerOrderEvents: tableSet.has('seller_order_events'),
    hasSlaFlaggedAt: colRows.length > 0,
  }

  if (ttlMs > 0) {
    cachedCapabilities = caps
    cachedCapabilitiesExpiresAt = now + ttlMs
  }
  return caps
}

export const SUBORDER_GMV_EXPR = '(so.item_subtotal_paise + so.shipping_total_paise)'

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function buildIstDateKeys(days, now = new Date()) {
  const todayStr = istDateFormatter.format(now)
  const [y, m, d] = todayStr.split('-').map(Number)
  const anchorUtc = Date.UTC(y, m - 1, d)
  const keys = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const dt = new Date(anchorUtc - i * 86400000)
    const yy = dt.getUTCFullYear()
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(dt.getUTCDate()).padStart(2, '0')
    keys.push(`${yy}-${mm}-${dd}`)
  }
  return keys
}

export function fillIstDailySeries(rows, days, zeroFactory, mapRow, now = new Date()) {
  const byDate = new Map()
  for (const row of rows) {
    byDate.set(String(row.date), mapRow(row))
  }
  return buildIstDateKeys(days, now).map((date) => byDate.get(date) || zeroFactory(date))
}
