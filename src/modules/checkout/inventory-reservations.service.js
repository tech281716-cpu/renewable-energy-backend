import { recordAuditLog } from '../audit/audit.repository.js'

const UNSAFE_PAYMENT_STATES = new Set(['created', 'pending', 'paid', 'needs_review', 'refunded', 'simulated'])
const SAFE_RELEASABLE_ORDER_STATES = new Set(['created', 'expired'])

/**
 * Lazily reclaims safely expired unpaid reservations for the already-locked
 * `sortedProductIds`. Never releases a hold when order payment_state or any
 * payment row is pending, paid, needs_review, refunded, or simulated.
 */
export async function reclaimExpiredReservationsForProducts(conn, sortedProductIds) {
  if (!Array.isArray(sortedProductIds) || sortedProductIds.length === 0) return []
  const placeholders = sortedProductIds.map(() => '?').join(', ')

  const [expiredRows] = await conn.query(
    `SELECT id, order_id AS orderId, product_id AS productId, quantity
     FROM inventory_reservations
     WHERE product_id IN (${placeholders})
       AND status = 'active'
       AND expires_at <= NOW(3)
     ORDER BY order_id ASC, product_id ASC
     FOR UPDATE`,
    sortedProductIds,
  )
  if (expiredRows.length === 0) return []

  const expiredOrderIds = [...new Set(expiredRows.map((r) => Number(r.orderId)))].sort((a, b) => a - b)
  const releasedOrderIds = []

  for (const orderId of expiredOrderIds) {
    const [[order]] = await conn.query(
      `SELECT id, payment_state AS paymentState
       FROM orders
       WHERE id = ?
       LIMIT 1
       FOR UPDATE`,
      [orderId],
    )
    if (!order || !SAFE_RELEASABLE_ORDER_STATES.has(order.paymentState)) {
      continue
    }

    const [paymentRows] = await conn.query(
      `SELECT id, status
       FROM payments
       WHERE order_id = ?
       FOR UPDATE`,
      [orderId],
    )
    if (paymentRows.length > 0 || paymentRows.some((p) => UNSAFE_PAYMENT_STATES.has(p.status))) {
      continue
    }

    const [orderActiveHolds] = await conn.query(
      `SELECT id, product_id AS productId, quantity
       FROM inventory_reservations
       WHERE order_id = ? AND status = 'active'
       ORDER BY product_id ASC
       FOR UPDATE`,
      [orderId],
    )
    if (orderActiveHolds.length === 0) continue

    // Lock any additional products on this order not already in sortedProductIds
    const allOrderProductIds = orderActiveHolds.map((h) => Number(h.productId))
    const extraProductIds = allOrderProductIds.filter((pid) => !sortedProductIds.includes(pid))
    if (extraProductIds.length > 0) {
      const extraPh = extraProductIds.map(() => '?').join(', ')
      await conn.query(
        `SELECT id FROM products WHERE id IN (${extraPh}) ORDER BY id ASC FOR UPDATE`,
        extraProductIds,
      )
    }

    const [relRes] = await conn.execute(
      `UPDATE inventory_reservations
       SET status = 'released', released_at = NOW(3)
       WHERE order_id = ? AND status = 'active'`,
      [orderId],
    )
    if (relRes.affectedRows === 0) continue

    for (const hold of orderActiveHolds) {
      await conn.execute(
        `UPDATE products
         SET reserved_qty = reserved_qty - ?
         WHERE id = ? AND reserved_qty >= ?`,
        [hold.quantity, hold.productId, hold.quantity],
      )
    }

    if (order.paymentState === 'created') {
      await conn.execute(
        `UPDATE orders SET payment_state = 'expired' WHERE id = ? AND payment_state = 'created'`,
        [orderId],
      )
    }
    await conn.execute(
      `UPDATE seller_orders
       SET status = 'cancelled'
       WHERE order_id = ? AND status = 'awaiting_payment'`,
      [orderId],
    )

    releasedOrderIds.push(orderId)
  }

  return releasedOrderIds
}

export async function cancelUnpaidBuyerOrder(pool, buyerId, orderId, requestMeta = {}) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()

    const [[order]] = await conn.query(
      `SELECT id, order_no AS orderNo, buyer_id AS buyerId, payment_state AS paymentState
       FROM orders
       WHERE id = ? AND buyer_id = ?
       LIMIT 1
       FOR UPDATE`,
      [orderId, buyerId],
    )
    if (!order) {
      const err = new Error('Order not found.')
      err.status = 404
      err.code = 'order_not_found'
      throw err
    }
    if (order.paymentState !== 'created') {
      const err = new Error('Only unpaid awaiting-payment orders can be cancelled.')
      err.status = 409
      err.code = 'invalid_order_state'
      throw err
    }

    const [paymentRows] = await conn.query(
      `SELECT id, status FROM payments WHERE order_id = ? FOR UPDATE`,
      [orderId],
    )
    if (paymentRows.some((p) => UNSAFE_PAYMENT_STATES.has(p.status))) {
      const err = new Error('Order has an active or ambiguous payment attempt and cannot be cancelled.')
      err.status = 409
      err.code = 'payment_attempt_exists'
      throw err
    }

    const [holds] = await conn.query(
      `SELECT id, product_id AS productId, quantity
       FROM inventory_reservations
       WHERE order_id = ? AND status = 'active'
       ORDER BY product_id ASC
       FOR UPDATE`,
      [orderId],
    )

    if (holds.length > 0) {
      const pids = holds.map((h) => Number(h.productId))
      const ph = pids.map(() => '?').join(', ')
      await conn.query(`SELECT id FROM products WHERE id IN (${ph}) ORDER BY id ASC FOR UPDATE`, pids)

      const [relRes] = await conn.execute(
        `UPDATE inventory_reservations
         SET status = 'released', released_at = NOW(3)
         WHERE order_id = ? AND status = 'active'`,
        [orderId],
      )
      if (relRes.affectedRows > 0) {
        for (const hold of holds) {
          await conn.execute(
            `UPDATE products SET reserved_qty = reserved_qty - ? WHERE id = ? AND reserved_qty >= ?`,
            [hold.quantity, hold.productId, hold.quantity],
          )
        }
      }
    }

    await conn.execute(`UPDATE orders SET payment_state = 'expired' WHERE id = ?`, [orderId])
    await conn.execute(
      `UPDATE seller_orders SET status = 'cancelled' WHERE order_id = ? AND status = 'awaiting_payment'`,
      [orderId],
    )

    await recordAuditLog(conn, {
      actorId: buyerId,
      action: 'buyer.unpaid_order_cancelled',
      entityType: 'order',
      entityId: String(orderId),
      metadata: { orderNo: order.orderNo, releasedHolds: holds.length },
      ipAddress: requestMeta.ipAddress,
      userAgent: requestMeta.userAgent,
    })

    await conn.commit()
    return { orderId, orderNo: order.orderNo, paymentState: 'expired', releasedHolds: holds.length }
  } catch (err) {
    await conn.rollback().catch(() => {})
    throw err
  } finally {
    conn.release()
  }
}
