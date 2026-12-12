export async function findSellerOrderForLocking(executor, sellerOrderId) {
  const [rows] = await executor.query(
    `SELECT so.id, so.order_id AS orderId, so.seller_id AS sellerId, so.suborder_no AS suborderNo,
            so.status, so.item_subtotal_paise AS itemSubtotalPaise, so.shipping_total_paise AS shippingTotalPaise,
            so.stock_restored_at AS stockRestoredAt,
            o.order_no AS orderNo, o.buyer_id AS buyerId, o.payment_state AS paymentState,
            sp.user_id AS sellerUserId, sp.store_name AS storeName
     FROM seller_orders so
     INNER JOIN orders o ON o.id = so.order_id
     INNER JOIN seller_profiles sp ON sp.id = so.seller_id
     WHERE so.id = ?
     LIMIT 1`,
    [sellerOrderId],
  )
  return rows[0] || null
}

/**
 * Enforces consistent lock ordering:
 * 1. orders -> 2. payments -> 3. seller_orders (by id) -> 4. products (by id ASC)
 */
export async function lockOrderAndSellerOrder(conn, { orderId, sellerOrderId }) {
  const [[order]] = await conn.query(
    `SELECT id, order_no AS orderNo, buyer_id AS buyerId, payment_state AS paymentState
     FROM orders
     WHERE id = ?
     LIMIT 1
     FOR UPDATE`,
    [orderId],
  )
  const [payments] = await conn.query(
    `SELECT id, status FROM payments WHERE order_id = ? ORDER BY id ASC FOR UPDATE`,
    [orderId],
  )
  const [[sellerOrder]] = await conn.query(
    `SELECT id, order_id AS orderId, seller_id AS sellerId, suborder_no AS suborderNo,
            status, item_subtotal_paise AS itemSubtotalPaise, shipping_total_paise AS shippingTotalPaise,
            stock_restored_at AS stockRestoredAt
     FROM seller_orders
     WHERE id = ?
     LIMIT 1
     FOR UPDATE`,
    [sellerOrderId],
  )
  return { order: order || null, payments, sellerOrder: sellerOrder || null }
}

export async function listSuborderItemsSorted(conn, sellerOrderId) {
  const [rows] = await conn.query(
    `SELECT id, product_id AS productId, quantity, title_snapshot AS titleSnapshot
     FROM order_items
     WHERE seller_order_id = ?
     ORDER BY product_id ASC, id ASC`,
    [sellerOrderId],
  )
  return rows
}

export async function insertSellerOrderEvent(conn, { sellerOrderId, actorId = null, actorRole, fromStatus = null, toStatus, note = null }) {
  await conn.execute(
    `INSERT INTO seller_order_events (seller_order_id, actor_id, actor_role, from_status, to_status, note)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sellerOrderId, actorId, actorRole, fromStatus, toStatus, note],
  )
}

export async function listSellerOrderEvents(executor, sellerOrderId) {
  const [rows] = await executor.query(
    `SELECT id, seller_order_id AS sellerOrderId, actor_id AS actorId, actor_role AS actorRole,
            from_status AS fromStatus, to_status AS toStatus, note, created_at AS createdAt
     FROM seller_order_events
     WHERE seller_order_id = ?
     ORDER BY created_at ASC, id ASC`,
    [sellerOrderId],
  )
  return rows
}

export async function upsertShipmentTracking(conn, { sellerOrderId, courier, trackingNumber }) {
  await conn.execute(
    `INSERT INTO shipments (seller_order_id, courier, tracking_number, shipped_at)
     VALUES (?, ?, ?, NOW(3))
     ON DUPLICATE KEY UPDATE
       courier = VALUES(courier),
       tracking_number = VALUES(tracking_number),
       shipped_at = COALESCE(shipped_at, NOW(3))`,
    [sellerOrderId, courier, trackingNumber],
  )
}

export async function markShipmentDelivered(conn, sellerOrderId) {
  await conn.execute(
    `UPDATE shipments
     SET delivered_at = COALESCE(delivered_at, NOW(3))
     WHERE seller_order_id = ?`,
    [sellerOrderId],
  )
}

export async function insertRefundObligationIdempotent(conn, { sellerOrderId, orderId, amountPaise, reason }) {
  await conn.execute(
    `INSERT INTO seller_order_refund_obligations (seller_order_id, order_id, amount_paise, reason, status)
     VALUES (?, ?, ?, ?, 'pending')
     ON DUPLICATE KEY UPDATE updated_at = updated_at`,
    [sellerOrderId, orderId, amountPaise, reason],
  )
}
