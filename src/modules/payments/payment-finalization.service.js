import { recordAuditLog } from '../audit/audit.repository.js'
import { createNotification } from '../notifications/notifications.repository.js'
import {
  findOrderForPaymentForUpdate,
  findPaymentByOrderId,
  findPaymentByProviderPaymentId,
  insertPaymentInitiation,
  updatePaymentOutcome,
  upsertOpenPaymentException,
} from './payments.repository.js'

async function withDeadlockRetry(pool, work, maxRetries = 2) {
  let attempt = 0
  while (true) {
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      const result = await work(conn)
      await conn.commit()
      return result
    } catch (err) {
      await conn.rollback().catch(() => {})
      if (err?.code === 'ER_LOCK_DEADLOCK' && attempt < maxRetries) {
        attempt += 1
        continue
      }
      throw err
    } finally {
      conn.release()
    }
  }
}

async function notifyAdminsNeedsReview(conn, { orderNo, orderId, reason }) {
  const [admins] = await conn.query(`SELECT id FROM users WHERE role = 'admin' AND status = 'active'`)
  for (const admin of admins) {
    await createNotification(conn, {
      userId: admin.id,
      type: 'payment_exception_review',
      title: `Payment exception review required: ${orderNo}`,
      body: `Order ${orderNo} entered needs_review (${reason}).`,
      entityType: 'order',
      entityId: orderId,
    })
  }
}

async function moveOrderToNeedsReview(
  conn,
  { order, paymentId, providerOrderId = null, providerPaymentId = null, capturedAt, exceptionType, reason, details = {}, actorId, source },
) {
  await updatePaymentOutcome(conn, {
    paymentId,
    status: 'needs_review',
    providerPaymentId: exceptionType === 'duplicate_payment' ? null : providerPaymentId,
    capturedAt,
  })
  await conn.execute(`UPDATE orders SET payment_state = 'needs_review' WHERE id = ?`, [order.id])
  await upsertOpenPaymentException(conn, {
    paymentId,
    orderId: order.id,
    providerOrderId,
    providerPaymentId,
    type: exceptionType,
    details: {
      reason,
      orderNo: order.orderNo,
      source,
      ...details,
    },
  })
  await notifyAdminsNeedsReview(conn, { orderNo: order.orderNo, orderId: order.id, reason })
  await recordAuditLog(conn, {
    actorId,
    action: 'payment.needs_review',
    entityType: 'order',
    entityId: String(order.id),
    metadata: {
      orderNo: order.orderNo,
      paymentId,
      providerPaymentId,
      exceptionType,
      reason,
      source,
    },
  })
  return { outcome: 'needs_review', exceptionType, reason, orderId: order.id, paymentState: 'needs_review' }
}

/**
 * Single authoritative transactional finalizer invoked by both verified
 * browser payment callbacks and authenticated Razorpay webhooks.
 */
export async function finalizeCapturedPayment(
  pool,
  { orderId, paymentId = null, providerOrderId = null, providerPaymentId, amountPaise, currency, capturedAt = new Date(), actorId = null, source = 'verify' },
) {
  return withDeadlockRetry(pool, async (conn) => {
    const order = await findOrderForPaymentForUpdate(conn, orderId)
    if (!order) {
      const err = new Error('Order not found.')
      err.status = 404
      err.code = 'order_not_found'
      throw err
    }

    let payment = paymentId
      ? (await conn.query(
          `SELECT id, order_id AS orderId, provider_order_id AS providerOrderId,
                  provider_payment_id AS providerPaymentId, amount_paise AS amountPaise, status
           FROM payments WHERE id = ? LIMIT 1 FOR UPDATE`,
          [paymentId],
        ))[0][0] || null
      : await findPaymentByOrderId(conn, order.id, { forUpdate: true })

    if (!payment) {
      const newPaymentId = await insertPaymentInitiation(conn, {
        orderId: order.id,
        amountPaise: order.grandTotalPaise,
        currency: order.currency,
        status: 'pending',
      })
      payment = {
        id: newPaymentId,
        orderId: order.id,
        providerOrderId,
        providerPaymentId: null,
        amountPaise: order.grandTotalPaise,
        status: 'pending',
      }
    }

    // Idempotent replay check
    if (order.paymentState === 'paid' && payment.status === 'paid') {
      if (!payment.providerPaymentId || payment.providerPaymentId === providerPaymentId) {
        return { outcome: 'already_paid', orderId: order.id, paymentState: 'paid' }
      }
      return moveOrderToNeedsReview(conn, {
        order,
        paymentId: payment.id,
        providerOrderId: providerOrderId || payment.providerOrderId,
        providerPaymentId,
        capturedAt,
        exceptionType: 'duplicate_payment',
        reason: 'duplicate_payment_on_paid_order',
        details: { existingProviderPaymentId: payment.providerPaymentId },
        actorId,
        source,
      })
    }

    // Ensure providerPaymentId is not already bound to another order
    if (providerPaymentId) {
      const existingByProvPay = await findPaymentByProviderPaymentId(conn, providerPaymentId)
      if (existingByProvPay && Number(existingByProvPay.orderId) !== Number(order.id)) {
        return moveOrderToNeedsReview(conn, {
          order,
          paymentId: payment.id,
          providerOrderId: providerOrderId || payment.providerOrderId,
          providerPaymentId,
          capturedAt,
          exceptionType: 'duplicate_payment',
          reason: 'provider_payment_bound_to_other_order',
          details: { otherOrderId: existingByProvPay.orderId },
          actorId,
          source,
        })
      }
    }

    // Verify authoritative currency and amount
    if (String(currency).toUpperCase() !== 'INR') {
      return moveOrderToNeedsReview(conn, {
        order,
        paymentId: payment.id,
        providerOrderId: providerOrderId || payment.providerOrderId,
        providerPaymentId,
        capturedAt,
        exceptionType: 'currency_mismatch',
        reason: 'currency_mismatch',
        details: { expectedCurrency: 'INR', receivedCurrency: String(currency) },
        actorId,
        source,
      })
    }
    if (Number(amountPaise) !== Number(order.grandTotalPaise)) {
      return moveOrderToNeedsReview(conn, {
        order,
        paymentId: payment.id,
        providerOrderId: providerOrderId || payment.providerOrderId,
        providerPaymentId,
        capturedAt,
        exceptionType: 'amount_mismatch',
        reason: 'amount_mismatch',
        details: { expectedAmountPaise: Number(order.grandTotalPaise), receivedAmountPaise: Number(amountPaise) },
        actorId,
        source,
      })
    }

    // Late capture after order expired/cancelled or holds released
    if (order.paymentState === 'expired' || order.paymentState === 'needs_review') {
      return moveOrderToNeedsReview(conn, {
        order,
        paymentId: payment.id,
        providerOrderId: providerOrderId || payment.providerOrderId,
        providerPaymentId,
        capturedAt,
        exceptionType: 'paid_after_cancel',
        reason: `late_capture_in_state_${order.paymentState}`,
        details: { amountPaise: Number(amountPaise) },
        actorId,
        source,
      })
    }

    // Lock active inventory reservations in sorted product_id order
    const [holds] = await conn.query(
      `SELECT id, product_id AS productId, quantity
       FROM inventory_reservations
       WHERE order_id = ? AND status = 'active'
       ORDER BY product_id ASC
       FOR UPDATE`,
      [order.id],
    )
    if (holds.length === 0) {
      return moveOrderToNeedsReview(conn, {
        order,
        paymentId: payment.id,
        providerOrderId: providerOrderId || payment.providerOrderId,
        providerPaymentId,
        capturedAt,
        exceptionType: 'paid_after_cancel',
        reason: 'no_active_reservations_at_capture',
        details: { amountPaise: Number(amountPaise) },
        actorId,
        source,
      })
    }

    const pids = holds.map((h) => Number(h.productId))
    const ph = pids.map(() => '?').join(', ')
    const [lockedProducts] = await conn.query(
      `SELECT id, stock_on_hand AS stockOnHand, reserved_qty AS reservedQty
       FROM products
       WHERE id IN (${ph})
       ORDER BY id ASC
       FOR UPDATE`,
      pids,
    )
    const prodMap = new Map(lockedProducts.map((p) => [Number(p.id), p]))

    for (const hold of holds) {
      const p = prodMap.get(Number(hold.productId))
      if (!p || Number(p.stockOnHand) < Number(hold.quantity) || Number(p.reservedQty) < Number(hold.quantity)) {
        return moveOrderToNeedsReview(conn, {
          order,
          paymentId: payment.id,
          providerOrderId: providerOrderId || payment.providerOrderId,
          providerPaymentId,
          capturedAt,
          exceptionType: 'finalization_failed',
          reason: 'insufficient_stock_or_reserved_at_capture',
          details: { productId: hold.productId, requiredQty: hold.quantity },
          actorId,
          source,
        })
      }
    }

    // Deduct physical stock & reserved quantity atomically once
    for (const hold of holds) {
      const [upd] = await conn.execute(
        `UPDATE products
         SET stock_on_hand = stock_on_hand - ?,
             reserved_qty = reserved_qty - ?
         WHERE id = ? AND stock_on_hand >= ? AND reserved_qty >= ?`,
        [hold.quantity, hold.quantity, hold.productId, hold.quantity, hold.quantity],
      )
      if (upd.affectedRows !== 1) {
        return moveOrderToNeedsReview(conn, {
          order,
          paymentId: payment.id,
          providerOrderId: providerOrderId || payment.providerOrderId,
          providerPaymentId,
          capturedAt,
          exceptionType: 'finalization_failed',
          reason: 'guarded_stock_deduction_failed',
          details: { productId: hold.productId, requiredQty: hold.quantity },
          actorId,
          source,
        })
      }
    }

    await conn.execute(
      `UPDATE inventory_reservations
       SET status = 'consumed', consumed_at = NOW(3)
       WHERE order_id = ? AND status = 'active'`,
      [order.id],
    )

    await updatePaymentOutcome(conn, {
      paymentId: payment.id,
      status: 'paid',
      providerPaymentId,
      capturedAt,
    })

    await conn.execute(`UPDATE orders SET payment_state = 'paid' WHERE id = ?`, [order.id])
    const [placedSellerOrders] = await conn.query(
      `SELECT id
       FROM seller_orders
       WHERE order_id = ? AND status = 'awaiting_payment'
       ORDER BY id ASC
       FOR UPDATE`,
      [order.id],
    )

    if (placedSellerOrders.length > 0) {
      await conn.execute(
        `UPDATE seller_orders
         SET status = 'placed'
         WHERE order_id = ? AND status = 'awaiting_payment'`,
        [order.id],
      )

      for (const so of placedSellerOrders) {
        const noteText = `Payment verified and sub-order placed (${source || 'payment_finalization'}${providerPaymentId ? `, payment=${providerPaymentId}` : ''})`.slice(0, 500)
        await conn.execute(
          `INSERT INTO seller_order_events
            (seller_order_id, actor_id, actor_role, from_status, to_status, note)
           VALUES (?, ?, 'system', 'awaiting_payment', 'placed', ?)`,
          [so.id, actorId || null, noteText],
        )
      }
    }

    // Conservative cart clearing: only clear/decrement cart lines not modified after order creation
    const [cartRows] = await conn.query(
      `SELECT id FROM carts WHERE buyer_id = ? LIMIT 1 FOR UPDATE`,
      [order.buyerId],
    )
    if (cartRows[0]) {
      const cartId = cartRows[0].id
      const [orderItemRows] = await conn.query(
        `SELECT oi.product_id AS productId, oi.quantity
         FROM order_items oi
         INNER JOIN seller_orders so ON so.id = oi.seller_order_id
         WHERE so.order_id = ?
         ORDER BY oi.product_id ASC`,
        [order.id],
      )
      const [cartItems] = await conn.query(
        `SELECT id, product_id AS productId, quantity, updated_at AS updatedAt
         FROM cart_items
         WHERE cart_id = ?
         ORDER BY product_id ASC
         FOR UPDATE`,
        [cartId],
      )
      const cartItemByProduct = new Map(cartItems.map((ci) => [Number(ci.productId), ci]))
      const orderCreatedMs = new Date(order.createdAt).getTime()

      for (const oi of orderItemRows) {
        const ci = cartItemByProduct.get(Number(oi.productId))
        if (!ci) continue
        // Preserve lines added or edited after checkout
        if (new Date(ci.updatedAt).getTime() > orderCreatedMs) continue
        if (Number(ci.quantity) <= Number(oi.quantity)) {
          await conn.execute(`DELETE FROM cart_items WHERE id = ?`, [ci.id])
        } else {
          await conn.execute(`UPDATE cart_items SET quantity = quantity - ? WHERE id = ?`, [oi.quantity, ci.id])
        }
      }
    }

    await createNotification(conn, {
      userId: order.buyerId,
      type: 'order_paid',
      title: `Payment confirmed for ${order.orderNo}`,
      body: `Your payment for order ${order.orderNo} has been verified and confirmed.`,
      entityType: 'order',
      entityId: order.id,
    })

    const [sellerUsers] = await conn.query(
      `SELECT DISTINCT sp.user_id AS userId, so.suborder_no AS suborderNo
       FROM seller_orders so
       INNER JOIN seller_profiles sp ON sp.id = so.seller_id
       WHERE so.order_id = ?`,
      [order.id],
    )
    for (const su of sellerUsers) {
      await createNotification(conn, {
        userId: su.userId,
        type: 'seller_order_placed',
        title: `New paid order ${su.suborderNo}`,
        body: `Suborder ${su.suborderNo} is paid and placed.`,
        entityType: 'order',
        entityId: order.id,
      })
    }

    await recordAuditLog(conn, {
      actorId: actorId ?? order.buyerId,
      action: 'payment.finalized',
      entityType: 'order',
      entityId: String(order.id),
      metadata: {
        orderNo: order.orderNo,
        paymentId: payment.id,
        providerPaymentId,
        amountPaise: Number(amountPaise),
        source,
      },
    })

    return { outcome: 'paid', orderId: order.id, paymentState: 'paid' }
  })
}
