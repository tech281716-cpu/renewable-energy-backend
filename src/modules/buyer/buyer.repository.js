import { getDashboardSchemaCapabilities } from '../dashboards/dashboard.sql.js'
import { deriveParentFulfilmentStatus } from '../orders/fulfilment-state-machine.js'

export async function getBuyerDashboardData(pool, buyerId) {
  const [[orderStats]] = await pool.query(
    `SELECT
       COUNT(*) AS totalOrders,
       SUM(CASE WHEN payment_state IN ('created', 'pending', 'paid', 'needs_review') THEN 1 ELSE 0 END) AS activeOrders
     FROM orders
     WHERE buyer_id = ?`,
    [buyerId],
  )

  const [[addressStats]] = await pool.query(
    `SELECT COUNT(*) AS savedAddresses FROM addresses WHERE buyer_id = ?`,
    [buyerId],
  )

  const [[notificationStats]] = await pool.query(
    `SELECT COUNT(*) AS unreadNotifications FROM notifications WHERE user_id = ? AND read_at IS NULL`,
    [buyerId],
  )

  const [recentOrders] = await pool.query(
    `SELECT id, order_no AS orderNo, grand_total_paise AS grandTotalPaise,
            currency, payment_state AS paymentState, created_at AS createdAt
     FROM orders
     WHERE buyer_id = ?
     ORDER BY created_at DESC
     LIMIT 5`,
    [buyerId],
  )

  return {
    metrics: {
      totalOrders: Number(orderStats?.totalOrders || 0),
      activeOrders: Number(orderStats?.activeOrders || 0),
      savedAddresses: Number(addressStats?.savedAddresses || 0),
      unreadNotifications: Number(notificationStats?.unreadNotifications || 0),
    },
    recentOrders,
  }
}

export async function getBuyerProfileById(pool, buyerId) {
  const [rows] = await pool.query(
    `SELECT id, email, full_name AS fullName, phone, role, status, email_verified_at AS emailVerifiedAt, created_at AS createdAt
     FROM users
     WHERE id = ? AND role = 'buyer'
     LIMIT 1`,
    [buyerId],
  )
  return rows[0] ?? null
}

export async function updateBuyerProfileById(pool, buyerId, { fullName, phone }) {
  await pool.query(
    `UPDATE users SET full_name = ?, phone = ? WHERE id = ? AND role = 'buyer'`,
    [fullName, phone ?? null, buyerId],
  )
  return getBuyerProfileById(pool, buyerId)
}

export async function listBuyerAddresses(pool, buyerId) {
  const [rows] = await pool.query(
    `SELECT id, label, recipient_name AS recipientName, phone, line1, line2, city,
            state_code AS stateCode, pincode, is_default AS isDefault, created_at AS createdAt, updated_at AS updatedAt
     FROM addresses
     WHERE buyer_id = ?
     ORDER BY is_default DESC, updated_at DESC`,
    [buyerId],
  )
  return rows.map((row) => ({ ...row, isDefault: Boolean(row.isDefault) }))
}

export async function findBuyerAddressById(executor, addressId, buyerId) {
  const [rows] = await executor.query(
    `SELECT id, label, recipient_name AS recipientName, phone, line1, line2, city,
            state_code AS stateCode, pincode, is_default AS isDefault, created_at AS createdAt, updated_at AS updatedAt
     FROM addresses
     WHERE id = ? AND buyer_id = ?
     LIMIT 1`,
    [addressId, buyerId],
  )
  if (!rows[0]) return null
  return { ...rows[0], isDefault: Boolean(rows[0].isDefault) }
}

export async function insertBuyerAddress(executor, buyerId, input) {
  if (input.isDefault) {
    await executor.query(`UPDATE addresses SET is_default = FALSE WHERE buyer_id = ?`, [buyerId])
  }
  const [result] = await executor.query(
    `INSERT INTO addresses (buyer_id, label, recipient_name, phone, line1, line2, city, state_code, pincode, is_default)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      buyerId,
      input.label ?? null,
      input.recipientName,
      input.phone,
      input.line1,
      input.line2 ?? null,
      input.city,
      input.stateCode,
      input.pincode,
      Boolean(input.isDefault),
    ],
  )
  return findBuyerAddressById(executor, result.insertId, buyerId)
}

export async function patchBuyerAddress(executor, addressId, buyerId, patch) {
  const existing = await findBuyerAddressById(executor, addressId, buyerId)
  if (!existing) return null

  if (patch.isDefault === true) {
    await executor.query(`UPDATE addresses SET is_default = FALSE WHERE buyer_id = ?`, [buyerId])
  }

  const next = {
    label: patch.label !== undefined ? patch.label : existing.label,
    recipientName: patch.recipientName !== undefined ? patch.recipientName : existing.recipientName,
    phone: patch.phone !== undefined ? patch.phone : existing.phone,
    line1: patch.line1 !== undefined ? patch.line1 : existing.line1,
    line2: patch.line2 !== undefined ? patch.line2 : existing.line2,
    city: patch.city !== undefined ? patch.city : existing.city,
    stateCode: patch.stateCode !== undefined ? patch.stateCode : existing.stateCode,
    pincode: patch.pincode !== undefined ? patch.pincode : existing.pincode,
    isDefault: patch.isDefault !== undefined ? Boolean(patch.isDefault) : existing.isDefault,
  }

  await executor.query(
    `UPDATE addresses
     SET label = ?, recipient_name = ?, phone = ?, line1 = ?, line2 = ?, city = ?, state_code = ?, pincode = ?, is_default = ?
     WHERE id = ? AND buyer_id = ?`,
    [
      next.label,
      next.recipientName,
      next.phone,
      next.line1,
      next.line2,
      next.city,
      next.stateCode,
      next.pincode,
      next.isDefault,
      addressId,
      buyerId,
    ],
  )
  return findBuyerAddressById(executor, addressId, buyerId)
}

export async function removeBuyerAddress(pool, addressId, buyerId) {
  const [result] = await pool.query(`DELETE FROM addresses WHERE id = ? AND buyer_id = ?`, [addressId, buyerId])
  return result.affectedRows > 0
}

export async function listBuyerOrdersPaginated(pool, buyerId, { page, pageSize }) {
  const offset = (page - 1) * pageSize
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM orders WHERE buyer_id = ?`, [buyerId])
  const [rows] = await pool.query(
    `SELECT o.id, o.order_no AS orderNo, o.currency, o.item_subtotal_paise AS itemSubtotalPaise,
            o.shipping_total_paise AS shippingTotalPaise, o.grand_total_paise AS grandTotalPaise,
            o.payment_state AS paymentState, o.created_at AS createdAt,
            (SELECT COUNT(*) FROM seller_orders so WHERE so.order_id = o.id) AS sellerOrderCount
     FROM orders o
     WHERE o.buyer_id = ?
     ORDER BY o.created_at DESC
     LIMIT ? OFFSET ?`,
    [buyerId, pageSize, offset],
  )

  return {
    items: rows.map((row) => ({ ...row, sellerOrderCount: Number(row.sellerOrderCount || 0) })),
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function findBuyerOrderDetail(pool, orderId, buyerId) {
  const [orderRows] = await pool.query(
    `SELECT id, order_no AS orderNo, address_snapshot AS addressSnapshot, currency,
            item_subtotal_paise AS itemSubtotalPaise, shipping_total_paise AS shippingTotalPaise,
            tax_inclusive AS taxInclusive, grand_total_paise AS grandTotalPaise,
            payment_state AS paymentState, created_at AS createdAt
     FROM orders
     WHERE id = ? AND buyer_id = ?
     LIMIT 1`,
    [orderId, buyerId],
  )
  const order = orderRows[0]
  if (!order) return null

  const [sellerOrders] = await pool.query(
    `SELECT so.id, so.suborder_no AS suborderNo, so.status, so.item_subtotal_paise AS itemSubtotalPaise,
            so.shipping_total_paise AS shippingTotalPaise, sp.store_name AS storeName,
            sh.courier, sh.tracking_number AS trackingNumber, sh.shipped_at AS shippedAt, sh.delivered_at AS deliveredAt
     FROM seller_orders so
     INNER JOIN seller_profiles sp ON sp.id = so.seller_id
     LEFT JOIN shipments sh ON sh.seller_order_id = so.id
     WHERE so.order_id = ?
     ORDER BY so.id ASC`,
    [order.id],
  )

  const sellerOrderIds = sellerOrders.map((so) => so.id)
  let itemsBySellerOrder = new Map()
  if (sellerOrderIds.length > 0) {
    const placeholders = sellerOrderIds.map(() => '?').join(', ')
    const [items] = await pool.query(
      `SELECT id, seller_order_id AS sellerOrderId, product_id AS productId,
              title_snapshot AS titleSnapshot, sku_snapshot AS skuSnapshot,
              unit_price_paise AS unitPricePaise, quantity, line_total_paise AS lineTotalPaise
       FROM order_items
       WHERE seller_order_id IN (${placeholders})
       ORDER BY id ASC`,
      sellerOrderIds,
    )
    itemsBySellerOrder = items.reduce((map, item) => {
      const list = map.get(item.sellerOrderId) || []
      list.push(item)
      map.set(item.sellerOrderId, list)
      return map
    }, new Map())
  }

  const caps = await getDashboardSchemaCapabilities(pool)
  let eventsBySellerOrder = new Map()
  if (caps.hasSellerOrderEvents && sellerOrderIds.length > 0) {
    const placeholders = sellerOrderIds.map(() => '?').join(', ')
    const [evRows] = await pool.query(
      `SELECT id, seller_order_id AS sellerOrderId, actor_role AS actorRole,
              from_status AS fromStatus, to_status AS toStatus, note, created_at AS createdAt
       FROM seller_order_events
       WHERE seller_order_id IN (${placeholders})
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

  const [reservations] = await pool.query(
    `SELECT product_id AS productId, quantity, status, expires_at AS expiresAt, released_at AS releasedAt
     FROM inventory_reservations
     WHERE order_id = ?
     ORDER BY id ASC`,
    [order.id],
  )

  const [paymentRows] = await pool.query(
    `SELECT id, provider, provider_order_id AS providerOrderId, provider_payment_id AS providerPaymentId,
            status, captured_at AS capturedAt, created_at AS createdAt
     FROM payments
     WHERE order_id = ?
     ORDER BY id DESC
     LIMIT 1`,
    [order.id],
  )
  const latestPayment = paymentRows[0] || null

  const rawSnap = typeof order.addressSnapshot === 'string' ? JSON.parse(order.addressSnapshot) : order.addressSnapshot || {}
  const { previewToken: _omitPreview, ...safeAddressSnapshot } = rawSnap

  return {
    ...order,
    fulfilmentStatus: deriveParentFulfilmentStatus(sellerOrders.map((so) => so.status)),
    addressSnapshot: safeAddressSnapshot,
    taxInclusive: Boolean(order.taxInclusive),
    canCancel: order.paymentState === 'created' && !latestPayment,
    payment: latestPayment,
    reservations,
    sellerOrders: sellerOrders.map((so) => ({
      ...so,
      items: itemsBySellerOrder.get(so.id) || [],
      events: eventsBySellerOrder.get(so.id) || [],
    })),
  }
}

export async function listBuyerNotificationsPaginated(pool, userId, { page, pageSize }) {
  const offset = (page - 1) * pageSize
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM notifications WHERE user_id = ?`, [userId])
  const [rows] = await pool.query(
    `SELECT id, type, title, body, entity_type AS entityType, entity_id AS entityId,
            read_at AS readAt, created_at AS createdAt
     FROM notifications
     WHERE user_id = ?
     ORDER BY created_at DESC
     LIMIT ? OFFSET ?`,
    [userId, pageSize, offset],
  )

  return {
    items: rows,
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function markBuyerNotificationAsRead(pool, notificationId, userId) {
  await pool.query(
    `UPDATE notifications SET read_at = COALESCE(read_at, UTC_TIMESTAMP(3)) WHERE id = ? AND user_id = ?`,
    [notificationId, userId],
  )
  const [rows] = await pool.query(
    `SELECT id, type, title, body, entity_type AS entityType, entity_id AS entityId,
            read_at AS readAt, created_at AS createdAt
     FROM notifications
     WHERE id = ? AND user_id = ?
     LIMIT 1`,
    [notificationId, userId],
  )
  return rows[0] ?? null
}

export async function getUserPasswordHashById(executor, userId) {
  const [rows] = await executor.query(`SELECT id, password_hash AS passwordHash FROM users WHERE id = ? LIMIT 1`, [userId])
  return rows[0] ?? null
}

export async function updatePasswordAndRevokeUserSessions(executor, userId, newPasswordHash) {
  await executor.query(`UPDATE users SET password_hash = ? WHERE id = ?`, [newPasswordHash, userId])
  await executor.query(`UPDATE sessions SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND revoked_at IS NULL`, [userId])
}
