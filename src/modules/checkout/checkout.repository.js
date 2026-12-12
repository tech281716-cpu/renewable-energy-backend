export async function findBuyerUserForCheckout(executor, buyerId, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? ' FOR UPDATE' : ''
  const [rows] = await executor.query(
    `SELECT id, email, full_name AS fullName, role, status
     FROM users
     WHERE id = ?
     LIMIT 1${lockSql}`,
    [buyerId],
  )
  return rows[0] || null
}

export async function findBuyerCartItemsForCheckout(executor, buyerId, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? ' FOR UPDATE' : ''
  const [cartRows] = await executor.query(
    `SELECT id, buyer_id AS buyerId FROM carts WHERE buyer_id = ? LIMIT 1${lockSql}`,
    [buyerId],
  )
  const cart = cartRows[0] || null
  if (!cart) return { cart: null, items: [] }

  const [items] = await executor.query(
    `SELECT id, cart_id AS cartId, product_id AS productId, quantity
     FROM cart_items
     WHERE cart_id = ?
     ORDER BY product_id ASC${lockSql}`,
    [cart.id],
  )
  return { cart, items }
}

export async function loadProductsForCheckout(executor, sortedProductIds, { forUpdate = false } = {}) {
  if (!Array.isArray(sortedProductIds) || sortedProductIds.length === 0) return []
  const placeholders = sortedProductIds.map(() => '?').join(', ')
  const lockSql = forUpdate ? ' FOR UPDATE' : ''
  const [rows] = await executor.query(
    `SELECT p.id, p.seller_id AS sellerId, p.category_id AS categoryId, p.brand_id AS brandId,
            p.sku, p.slug, p.title, p.price_paise AS pricePaise,
            p.stock_on_hand AS stockOnHand, p.reserved_qty AS reservedQty,
            p.status, p.published_at AS publishedAt,
            sp.store_name AS storeName, sp.state_code AS sellerStateCode,
            sp.kyc_status AS sellerKycStatus, sp.commission_bps_override AS commissionOverrideBps,
            u.status AS sellerUserStatus,
            c.name AS categoryName, c.active AS categoryActive,
            b.name AS brandName, b.active AS brandActive,
            EXISTS(
              SELECT 1 FROM seller_categories sc
              WHERE sc.seller_id = p.seller_id
                AND sc.category_id = p.category_id
                AND sc.status = 'approved'
            ) AS sellerCategoryApproved
     FROM products p
     INNER JOIN seller_profiles sp ON sp.id = p.seller_id
     INNER JOIN users u ON u.id = sp.user_id
     INNER JOIN categories c ON c.id = p.category_id
     LEFT JOIN brands b ON b.id = p.brand_id
     WHERE p.id IN (${placeholders})
     ORDER BY p.id ASC${lockSql}`,
    sortedProductIds,
  )
  return rows
}

export async function findOrderByIdempotencyKey(executor, buyerId, idempotencyKey, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? ' FOR UPDATE' : ''
  const [rows] = await executor.query(
    `SELECT id, order_no AS orderNo, buyer_id AS buyerId, idempotency_key AS idempotencyKey,
            address_snapshot AS addressSnapshot, item_subtotal_paise AS itemSubtotalPaise,
            shipping_total_paise AS shippingTotalPaise, grand_total_paise AS grandTotalPaise,
            payment_state AS paymentState
     FROM orders
     WHERE buyer_id = ? AND idempotency_key = ?
     LIMIT 1${lockSql}`,
    [buyerId, idempotencyKey],
  )
  return rows[0] || null
}

export async function findActiveUnpaidOrderForBuyer(executor, buyerId) {
  const [rows] = await executor.query(
    `SELECT o.id, o.order_no AS orderNo
     FROM orders o
     WHERE o.buyer_id = ?
       AND o.payment_state = 'created'
       AND EXISTS (
         SELECT 1 FROM inventory_reservations ir
         WHERE ir.order_id = o.id
           AND ir.status = 'active'
           AND ir.expires_at > NOW(3)
       )
     LIMIT 1`,
    [buyerId],
  )
  return rows[0] || null
}

export async function getDefaultCommissionBps(executor) {
  const [rows] = await executor.query(
    `SELECT setting_value AS settingValue
     FROM settings
     WHERE setting_key = 'default_commission_bps'
     LIMIT 1`,
  )
  const row = rows[0]
  if (!row) return 800
  const parsed = typeof row.settingValue === 'string' ? JSON.parse(row.settingValue) : row.settingValue
  return Number.isInteger(parsed?.value) && parsed.value >= 0 && parsed.value <= 10000 ? parsed.value : 800
}

export async function insertParentOrder(
  conn,
  { orderNo, buyerId, idempotencyKey, addressSnapshot, itemSubtotalPaise, shippingTotalPaise, grandTotalPaise },
) {
  const [res] = await conn.execute(
    `INSERT INTO orders (
       order_no, buyer_id, idempotency_key, address_snapshot, currency,
       item_subtotal_paise, shipping_total_paise, tax_inclusive, tax_component_paise,
       grand_total_paise, payment_state
     ) VALUES (?, ?, ?, ?, 'INR', ?, ?, TRUE, NULL, ?, 'created')`,
    [
      orderNo,
      buyerId,
      idempotencyKey,
      JSON.stringify(addressSnapshot),
      itemSubtotalPaise,
      shippingTotalPaise,
      grandTotalPaise,
    ],
  )
  return res.insertId
}

export async function insertSellerOrder(
  conn,
  { orderId, sellerId, suborderNo, itemSubtotalPaise, shippingTotalPaise, commissionBps, commissionPaise, sellerEarningPaise },
) {
  const [res] = await conn.execute(
    `INSERT INTO seller_orders (
       order_id, seller_id, suborder_no, status,
       item_subtotal_paise, shipping_total_paise,
       commission_bps, commission_paise, seller_earning_paise
     ) VALUES (?, ?, ?, 'awaiting_payment', ?, ?, ?, ?, ?)`,
    [orderId, sellerId, suborderNo, itemSubtotalPaise, shippingTotalPaise, commissionBps, commissionPaise, sellerEarningPaise],
  )
  return res.insertId
}

export async function insertOrderItemSnapshot(
  conn,
  { sellerOrderId, productId, titleSnapshot, skuSnapshot, unitPricePaise, quantity, lineTotalPaise },
) {
  const [res] = await conn.execute(
    `INSERT INTO order_items (
       seller_order_id, product_id, title_snapshot, sku_snapshot,
       unit_price_paise, tax_inclusive, quantity, line_total_paise
     ) VALUES (?, ?, ?, ?, ?, TRUE, ?, ?)`,
    [sellerOrderId, productId, titleSnapshot, skuSnapshot, unitPricePaise, quantity, lineTotalPaise],
  )
  return res.insertId
}

export async function reserveProductStockAtomically(conn, { orderId, productId, quantity, reservationMinutes = 15 }) {
  const [upd] = await conn.execute(
    `UPDATE products
     SET reserved_qty = reserved_qty + ?
     WHERE id = ? AND (CAST(stock_on_hand AS SIGNED) - CAST(reserved_qty AS SIGNED)) >= ?`,
    [quantity, productId, quantity],
  )
  if (upd.affectedRows !== 1) {
    return false
  }

  await conn.execute(
    `INSERT INTO inventory_reservations (order_id, product_id, quantity, status, expires_at)
     VALUES (?, ?, ?, 'active', DATE_ADD(NOW(3), INTERVAL ? MINUTE))`,
    [orderId, productId, quantity, reservationMinutes],
  )
  return true
}
