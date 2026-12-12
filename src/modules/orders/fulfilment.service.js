import { withSingleRunLease } from '../../utils/job-lease.js'
import { recordAuditLog } from '../audit/audit.repository.js'
import { createNotification } from '../notifications/notifications.repository.js'
import { assertAllowedTransition, deriveParentFulfilmentStatus } from './fulfilment-state-machine.js'
import {
  findSellerOrderForLocking,
  insertRefundObligationIdempotent,
  insertSellerOrderEvent,
  listSellerOrderEvents,
  listSuborderItemsSorted,
  lockOrderAndSellerOrder,
  markShipmentDelivered,
  upsertShipmentTracking,
} from './fulfilment.repository.js'

function createError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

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

async function notifyAdmins(conn, { type, title, body, entityType, entityId }) {
  const [admins] = await conn.query(`SELECT id FROM users WHERE role = 'admin' AND status = 'active'`)
  for (const admin of admins) {
    await createNotification(conn, { userId: admin.id, type, title, body, entityType, entityId })
  }
}

async function restoreSuborderStockOnce(conn, { order, sellerOrder, reason }) {
  // Never restore stock if already restored; never release already-consumed reservations
  if (sellerOrder.stockRestoredAt) {
    return { restoredUnits: 0, alreadyRestored: true }
  }

  const items = await listSuborderItemsSorted(conn, sellerOrder.id)
  const productIds = [...new Set(items.map((i) => Number(i.productId)))].sort((a, b) => a - b)
  if (productIds.length > 0) {
    const ph = productIds.map(() => '?').join(', ')
    await conn.query(`SELECT id FROM products WHERE id IN (${ph}) ORDER BY id ASC FOR UPDATE`, productIds)
  }

  const [markRes] = await conn.execute(
    `UPDATE seller_orders
     SET stock_restored_at = NOW(3), rejection_reason = ?
     WHERE id = ? AND stock_restored_at IS NULL`,
    [reason, sellerOrder.id],
  )
  if (markRes.affectedRows !== 1) {
    return { restoredUnits: 0, alreadyRestored: true }
  }

  let restoredUnits = 0
  for (const item of items) {
    await conn.execute(
      `UPDATE products SET stock_on_hand = stock_on_hand + ? WHERE id = ?`,
      [item.quantity, item.productId],
    )
    restoredUnits += Number(item.quantity)
  }

  const refundAmountPaise = Number(sellerOrder.itemSubtotalPaise) + Number(sellerOrder.shippingTotalPaise)
  await insertRefundObligationIdempotent(conn, {
    sellerOrderId: sellerOrder.id,
    orderId: order.id,
    amountPaise: refundAmountPaise,
    reason,
  })

  return { restoredUnits, refundAmountPaise, alreadyRestored: false }
}

export function createFulfilmentService(pool, { env = process.env } = {}) {
  const slaHours = Math.max(1, Number(env.SELLER_ACCEPT_SLA_HOURS || 48))
  const autoCompleteDays = Math.max(1, Number(env.SELLER_AUTO_COMPLETE_DAYS || 7))

  async function executeTransition({
    actorId,
    actorRole,
    sellerOrderId,
    toStatus,
    note = null,
    reason = null,
    courier = null,
    trackingNumber = null,
    expectedSellerProfileId = null,
    expectedBuyerId = null,
    requestMeta = {},
  }) {
    let resolvedSellerProfileId = expectedSellerProfileId
    if (actorRole === 'seller' && resolvedSellerProfileId == null) {
      const [spRows] = await pool.query(`SELECT id FROM seller_profiles WHERE user_id = ? LIMIT 1`, [actorId])
      if (!spRows[0]) {
        throw createError(403, 'seller_profile_required', 'Seller profile not found.')
      }
      resolvedSellerProfileId = Number(spRows[0].id)
    }

    const meta = await findSellerOrderForLocking(pool, sellerOrderId)
    if (!meta) {
      throw createError(404, 'order_not_found', 'Seller order not found.')
    }
    if (resolvedSellerProfileId !== null && Number(meta.sellerId) !== Number(resolvedSellerProfileId)) {
      throw createError(404, 'order_not_found', 'Seller order not found.')
    }
    if (expectedBuyerId !== null && Number(meta.buyerId) !== Number(expectedBuyerId)) {
      throw createError(404, 'order_not_found', 'Order not found.')
    }

    return withDeadlockRetry(pool, async (conn) => {
      // Single documented lock order: orders -> payments -> seller_orders -> products by id
      const { order, sellerOrder } = await lockOrderAndSellerOrder(conn, {
        orderId: meta.orderId,
        sellerOrderId: meta.id,
      })
      if (!order || !sellerOrder) {
        throw createError(404, 'order_not_found', 'Seller order not found.')
      }

      if (order.paymentState !== 'paid') {
        throw createError(409, 'payment_not_verified', 'Fulfilment actions require verified paid order status.')
      }

      const fromStatus = sellerOrder.status
      assertAllowedTransition(actorRole, fromStatus, toStatus)

      let restoration = null
      if (toStatus === 'cancelled') {
        restoration = await restoreSuborderStockOnce(conn, {
          order,
          sellerOrder,
          reason: reason || note || 'Cancelled by authorised actor',
        })
      }

      if (toStatus === 'shipped') {
        await upsertShipmentTracking(conn, { sellerOrderId: sellerOrder.id, courier, trackingNumber })
      } else if (toStatus === 'delivered') {
        await markShipmentDelivered(conn, sellerOrder.id)
      }

      await conn.execute(`UPDATE seller_orders SET status = ? WHERE id = ?`, [toStatus, sellerOrder.id])

      await insertSellerOrderEvent(conn, {
        sellerOrderId: sellerOrder.id,
        actorId,
        actorRole,
        fromStatus,
        toStatus,
        note: reason || note || null,
      })

      await createNotification(conn, {
        userId: order.buyerId,
        type: `suborder_${toStatus}`,
        title: `Order ${sellerOrder.suborderNo}: ${toStatus}`,
        body:
          toStatus === 'cancelled'
            ? `Item(s) from ${meta.storeName} (${sellerOrder.suborderNo}) were cancelled; refund obligation recorded.`
            : `Your shipment ${sellerOrder.suborderNo} from ${meta.storeName} is now ${toStatus}.`,
        entityType: 'order',
        entityId: order.id,
      })

      if (toStatus === 'cancelled' && actorRole === 'seller') {
        await notifyAdmins(conn, {
          type: 'seller_suborder_rejected',
          title: `Seller rejected paid suborder ${sellerOrder.suborderNo}`,
          body: `${meta.storeName} rejected ${sellerOrder.suborderNo}. Refund obligation: ${restoration?.refundAmountPaise ?? 0} paise.`,
          entityType: 'seller_order',
          entityId: sellerOrder.id,
        })
      }

      await recordAuditLog(conn, {
        actorId,
        action: `${actorRole}.suborder_${toStatus}`,
        entityType: 'seller_order',
        entityId: String(sellerOrder.id),
        metadata: {
          orderId: order.id,
          suborderNo: sellerOrder.suborderNo,
          fromStatus,
          toStatus,
          reason: reason || note || null,
          restoredUnits: restoration?.restoredUnits ?? 0,
        },
        ipAddress: requestMeta.ipAddress,
        userAgent: requestMeta.userAgent,
      })

      const [siblingRows] = await conn.query(`SELECT status FROM seller_orders WHERE order_id = ?`, [order.id])
      const parentFulfilmentStatus = deriveParentFulfilmentStatus(siblingRows.map((r) => r.status))
      const events = await listSellerOrderEvents(conn, sellerOrder.id)

      return {
        sellerOrderId: sellerOrder.id,
        orderId: order.id,
        suborderNo: sellerOrder.suborderNo,
        status: toStatus,
        parentFulfilmentStatus,
        restoration,
        events,
      }
    })
  }

  return {
    acceptBySeller(sellerProfileId, sellerUserId, sellerOrderId, { note } = {}, requestMeta) {
      return executeTransition({
        actorId: sellerUserId,
        actorRole: 'seller',
        sellerOrderId,
        toStatus: 'accepted',
        note,
        expectedSellerProfileId: sellerProfileId,
        requestMeta,
      })
    },

    rejectBySeller(sellerProfileId, sellerUserId, sellerOrderId, { reason }, requestMeta) {
      return executeTransition({
        actorId: sellerUserId,
        actorRole: 'seller',
        sellerOrderId,
        toStatus: 'cancelled',
        reason,
        expectedSellerProfileId: sellerProfileId,
        requestMeta,
      })
    },

    packBySeller(sellerProfileId, sellerUserId, sellerOrderId, { note } = {}, requestMeta) {
      return executeTransition({
        actorId: sellerUserId,
        actorRole: 'seller',
        sellerOrderId,
        toStatus: 'packed',
        note,
        expectedSellerProfileId: sellerProfileId,
        requestMeta,
      })
    },

    shipBySeller(sellerProfileId, sellerUserId, sellerOrderId, { courier, trackingNumber }, requestMeta) {
      return executeTransition({
        actorId: sellerUserId,
        actorRole: 'seller',
        sellerOrderId,
        toStatus: 'shipped',
        courier,
        trackingNumber,
        note: `Shipped via ${courier} (${trackingNumber})`,
        expectedSellerProfileId: sellerProfileId,
        requestMeta,
      })
    },

    deliverBySeller(sellerProfileId, sellerUserId, sellerOrderId, { note } = {}, requestMeta) {
      return executeTransition({
        actorId: sellerUserId,
        actorRole: 'seller',
        sellerOrderId,
        toStatus: 'delivered',
        note,
        expectedSellerProfileId: sellerProfileId,
        requestMeta,
      })
    },

    confirmDeliveryByBuyer(buyerUserId, sellerOrderId, { note } = {}, requestMeta) {
      return executeTransition({
        actorId: buyerUserId,
        actorRole: 'buyer',
        sellerOrderId,
        toStatus: 'completed',
        note: note || 'Buyer confirmed delivery.',
        expectedBuyerId: buyerUserId,
        requestMeta,
      })
    },

    adminOverride(adminUserId, sellerOrderId, { toStatus, reason }, requestMeta) {
      return executeTransition({
        actorId: adminUserId,
        actorRole: 'admin',
        sellerOrderId,
        toStatus,
        reason,
        requestMeta,
      })
    },

    flagOverdueUnacceptedSuborders({ hours = slaHours } = {}) {
      return withSingleRunLease(pool, 'aminoweb_job_sla_flag', async () => {
        const [candidates] = await pool.query(
          `SELECT so.id, so.order_id AS orderId, so.suborder_no AS suborderNo, sp.store_name AS storeName
           FROM seller_orders so
           INNER JOIN orders o ON o.id = so.order_id
           INNER JOIN seller_profiles sp ON sp.id = so.seller_id
           WHERE so.status = 'placed'
             AND o.payment_state = 'paid'
             AND so.sla_flagged_at IS NULL
             AND so.updated_at <= DATE_SUB(NOW(3), INTERVAL ? HOUR)
           ORDER BY so.id ASC`,
          [hours],
        )

        let flagged = 0
        for (const c of candidates) {
          await withDeadlockRetry(pool, async (conn) => {
            const { sellerOrder } = await lockOrderAndSellerOrder(conn, { orderId: c.orderId, sellerOrderId: c.id })
            if (!sellerOrder || sellerOrder.status !== 'placed') return
            const [upd] = await conn.execute(
              `UPDATE seller_orders SET sla_flagged_at = NOW(3) WHERE id = ? AND status = 'placed' AND sla_flagged_at IS NULL`,
              [sellerOrder.id],
            )
            if (upd.affectedRows !== 1) return
            await notifyAdmins(conn, {
              type: 'suborder_sla_overdue',
              title: `SLA alert: ${c.suborderNo} unaccepted > ${hours}h`,
              body: `${c.storeName} has not accepted paid suborder ${c.suborderNo}.`,
              entityType: 'seller_order',
              entityId: c.id,
            })
            await recordAuditLog(conn, {
              actorId: null,
              action: 'system.suborder_sla_flagged',
              entityType: 'seller_order',
              entityId: String(c.id),
              metadata: { suborderNo: c.suborderNo, slaHours: hours },
            })
            flagged += 1
          })
        }
        return { checked: candidates.length, flagged }
      })
    },

    autoCompleteDeliveredSuborders({ days = autoCompleteDays } = {}) {
      return withSingleRunLease(pool, 'aminoweb_job_auto_complete', async () => {
        const [candidates] = await pool.query(
          `SELECT so.id, so.order_id AS orderId, so.suborder_no AS suborderNo
           FROM seller_orders so
           INNER JOIN orders o ON o.id = so.order_id
           LEFT JOIN shipments sh ON sh.seller_order_id = so.id
           WHERE so.status = 'delivered'
             AND o.payment_state = 'paid'
             AND NOT EXISTS (
               SELECT 1 FROM payment_exceptions pe
               WHERE pe.order_id = o.id AND pe.status = 'open'
             )
             AND COALESCE(
               sh.delivered_at,
               (SELECT MAX(soe.created_at) FROM seller_order_events soe WHERE soe.seller_order_id = so.id AND soe.to_status = 'delivered'),
               so.updated_at
             ) <= DATE_SUB(NOW(3), INTERVAL ? DAY)
           ORDER BY so.id ASC`,
          [days],
        )

        let completed = 0
        for (const c of candidates) {
          await withDeadlockRetry(pool, async (conn) => {
            const { order, sellerOrder } = await lockOrderAndSellerOrder(conn, { orderId: c.orderId, sellerOrderId: c.id })
            if (!order || !sellerOrder || order.paymentState !== 'paid' || sellerOrder.status !== 'delivered') return
            const [[openDispute]] = await conn.query(
              `SELECT id FROM payment_exceptions WHERE order_id = ? AND status = 'open' LIMIT 1`,
              [order.id],
            )
            if (openDispute) return

            await conn.execute(
              `UPDATE seller_orders SET status = 'completed' WHERE id = ? AND status = 'delivered'`,
              [sellerOrder.id],
            )
            await insertSellerOrderEvent(conn, {
              sellerOrderId: sellerOrder.id,
              actorId: null,
              actorRole: 'system',
              fromStatus: 'delivered',
              toStatus: 'completed',
              note: `Auto-completed after ${days}-day delivery window.`,
            })
            await createNotification(conn, {
              userId: order.buyerId,
              type: 'suborder_completed',
              title: `Order ${c.suborderNo} completed`,
              body: `Suborder ${c.suborderNo} was automatically marked completed after delivery.`,
              entityType: 'order',
              entityId: order.id,
            })
            await recordAuditLog(conn, {
              actorId: null,
              action: 'system.suborder_auto_completed',
              entityType: 'seller_order',
              entityId: String(sellerOrder.id),
              metadata: { suborderNo: c.suborderNo, days },
            })
            completed += 1
          })
        }
        return { checked: candidates.length, completed }
      })
    },
  }
}
