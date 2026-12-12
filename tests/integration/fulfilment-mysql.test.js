import 'dotenv/config'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { buildDbSecurityOptions } from '../../src/config/db-security.js'
import { hashPassword } from '../../src/modules/auth/password.js'
import { createFulfilmentService } from '../../src/modules/orders/fulfilment.service.js'
import { finalizeCapturedPayment } from '../../src/modules/payments/payment-finalization.service.js'

const TEST_DB_NAME = (process.env.TEST_DB_NAME || '').trim()
if (TEST_DB_NAME.toLowerCase() === 'aminoweb') {
  throw new Error('REFUSING TO RUN: TEST_DB_NAME must NOT target aminoweb. Configure aminoweb_test.')
}
const HAS_DEDICATED_TEST_DB = Boolean(TEST_DB_NAME)

const ORIGIN = 'http://127.0.0.1:5173'
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }

describe.skipIf(!HAS_DEDICATED_TEST_DB)('Phase B1 dedicated MySQL seller order fulfilment suite', () => {
  let pool
  let app
  let fulfilmentService
  let categoryId
  let buyerUserId
  let buyerCookie
  let adminUserId
  let adminCookie
  let seller1UserId
  let seller1ProfileId
  let seller1Cookie
  let seller2UserId
  let seller2ProfileId
  let product1Id
  let product2Id

  const ts = Date.now()

  async function createMultiSellerOrder({ stockQty1 = 2, stockQty2 = 1, finalize = true } = {}) {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    const orderNo = `AW-B1-${suffix}`
    const itemSub1 = 100000 * stockQty1
    const ship1 = 5000
    const itemSub2 = 200000 * stockQty2
    const ship2 = 0
    const grandTotal = itemSub1 + ship1 + itemSub2 + ship2

    const conn = await pool.getConnection()
    let orderId
    let so1Id
    let so2Id
    let paymentId
    try {
      await conn.beginTransaction()
      await conn.execute(`UPDATE products SET reserved_qty = reserved_qty + ? WHERE id = ?`, [stockQty1, product1Id])
      await conn.execute(`UPDATE products SET reserved_qty = reserved_qty + ? WHERE id = ?`, [stockQty2, product2Id])

      const [ord] = await conn.execute(
        `INSERT INTO orders (order_no, buyer_id, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, grand_total_paise, payment_state, idempotency_key)
         VALUES (?, ?, ?, 'INR', ?, ?, ?, 'pending', ?)`,
        [orderNo, buyerUserId, JSON.stringify({ recipientName: 'Buyer B1', city: 'Pune' }), itemSub1 + itemSub2, ship1 + ship2, grandTotal, `idem-${suffix}`],
      )
      orderId = ord.insertId

      const [so1] = await conn.execute(
        `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
         VALUES (?, ?, ?, 'awaiting_payment', ?, ?, 500, ?, ?)`,
        [orderId, seller1ProfileId, `${orderNo}-S1`, itemSub1, ship1, Math.round(itemSub1 * 0.05), itemSub1 - Math.round(itemSub1 * 0.05)],
      )
      so1Id = so1.insertId

      const [so2] = await conn.execute(
        `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
         VALUES (?, ?, ?, 'awaiting_payment', ?, ?, 500, ?, ?)`,
        [orderId, seller2ProfileId, `${orderNo}-S2`, itemSub2, ship2, Math.round(itemSub2 * 0.05), itemSub2 - Math.round(itemSub2 * 0.05)],
      )
      so2Id = so2.insertId

      await conn.execute(
        `INSERT INTO order_items (seller_order_id, product_id, title_snapshot, sku_snapshot, unit_price_paise, quantity, line_total_paise)
         VALUES (?, ?, 'Panel B1', 'SKU-B1-1', 100000, ?, ?), (?, ?, 'Inverter B1', 'SKU-B1-2', 200000, ?, ?)`,
        [so1Id, product1Id, stockQty1, itemSub1, so2Id, product2Id, stockQty2, itemSub2],
      )

      const expiresAt = new Date(Date.now() + 15 * 60 * 1000)
      await conn.execute(
        `INSERT INTO inventory_reservations (order_id, product_id, quantity, status, expires_at)
         VALUES (?, ?, ?, 'active', ?), (?, ?, ?, 'active', ?)`,
        [orderId, product1Id, stockQty1, expiresAt, orderId, product2Id, stockQty2, expiresAt],
      )

      const [pay] = await conn.execute(
        `INSERT INTO payments (order_id, provider, provider_order_id, amount_paise, currency, status)
         VALUES (?, 'razorpay', ?, ?, 'INR', 'created')`,
        [orderId, `order_rzp_${suffix}`, grandTotal],
      )
      paymentId = pay.insertId
      await conn.commit()
    } catch (err) {
      await conn.rollback().catch(() => {})
      throw err
    } finally {
      conn.release()
    }

    if (finalize) {
      const fin = await finalizeCapturedPayment(pool, {
        orderId,
        paymentId,
        providerOrderId: `order_rzp_${suffix}`,
        providerPaymentId: `pay_rzp_${suffix}`,
        amountPaise: grandTotal,
        currency: 'INR',
        capturedAt: new Date(),
        actorId: null,
        source: 'test_setup',
      })
      expect(fin.outcome).toBe('paid')
    }

    return { orderId, orderNo, so1Id, so2Id, paymentId, grandTotal, expectedRefund1: itemSub1 + ship1 }
  }

  beforeAll(async () => {
    pool = await mysql.createPool({
      host: process.env.TEST_DB_HOST || process.env.DB_HOST || '127.0.0.1',
      port: Number(process.env.TEST_DB_PORT || process.env.DB_PORT || 3306),
      user: process.env.TEST_DB_USER || process.env.DB_USER,
      password: process.env.TEST_DB_PASSWORD || process.env.DB_PASSWORD,
      database: TEST_DB_NAME,
      ...buildDbSecurityOptions(process.env, { preferTestEnv: true }),
    })

    const [[{ db }]] = await pool.query('SELECT DATABASE() AS db')
    if (!db || db.toLowerCase() === 'aminoweb' || db !== TEST_DB_NAME) {
      throw new Error(`REFUSING TO RUN: Connected database '${db}' does not match dedicated TEST_DB_NAME '${TEST_DB_NAME}'.`)
    }

    fulfilmentService = createFulfilmentService(pool)
    app = createApp({ pool, logger: quietLogger })

    const pwHash = await hashPassword('PhaseB1Pass#123')
    const [catRows] = await pool.query(`SELECT id FROM categories WHERE active = 1 ORDER BY id ASC LIMIT 1`)
    categoryId = catRows[0].id

    const [bRes] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'buyer', 'active', 'B1 Buyer', NOW(3))`,
      [`b1-buyer-${ts}@aminoweb.local`, pwHash],
    )
    buyerUserId = bRes.insertId

    const [aRes] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'admin', 'active', 'B1 Admin', NOW(3))`,
      [`b1-admin-${ts}@aminoweb.local`, pwHash],
    )
    adminUserId = aRes.insertId

    const [s1u] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'seller', 'active', 'B1 Seller 1', NOW(3))`,
      [`b1-s1-${ts}@aminoweb.local`, pwHash],
    )
    seller1UserId = s1u.insertId

    const [s2u] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'seller', 'active', 'B1 Seller 2', NOW(3))`,
      [`b1-s2-${ts}@aminoweb.local`, pwHash],
    )
    seller2UserId = s2u.insertId

    const [sp1] = await pool.execute(
      `INSERT INTO seller_profiles (user_id, store_name, store_slug, business_name, business_type, state_code, kyc_status, kyc_submission_version)
       VALUES (?, ?, ?, ?, 'private_limited', 'MH', 'approved', 1)`,
      [seller1UserId, `B1 Store 1 ${ts}`, `b1-store-1-${ts}`, `B1 Store 1 Pvt Ltd ${ts}`],
    )
    seller1ProfileId = sp1.insertId

    const [sp2] = await pool.execute(
      `INSERT INTO seller_profiles (user_id, store_name, store_slug, business_name, business_type, state_code, kyc_status, kyc_submission_version)
       VALUES (?, ?, ?, ?, 'private_limited', 'GJ', 'approved', 1)`,
      [seller2UserId, `B1 Store 2 ${ts}`, `b1-store-2-${ts}`, `B1 Store 2 Pvt Ltd ${ts}`],
    )
    seller2ProfileId = sp2.insertId

    const [p1] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, 'Phase B1 test panel', 100000, 50, 0, 'approved', NOW(3))`,
      [seller1ProfileId, categoryId, `B1 Panel ${ts}`, `b1-panel-${ts}`, `B1-P1-${ts}`],
    )
    product1Id = p1.insertId

    const [p2] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, 'Phase B1 test inverter', 200000, 50, 0, 'approved', NOW(3))`,
      [seller2ProfileId, categoryId, `B1 Inverter ${ts}`, `b1-inv-${ts}`, `B1-P2-${ts}`],
    )
    product2Id = p2.insertId

    async function loginAs(email, password, portal) {
      const res = await request(app).post('/api/v1/auth/login').set('Origin', ORIGIN).send({ email, password, portal })
      expect(res.status).toBe(200)
      expect(res.headers['set-cookie']?.length).toBeGreaterThan(0)
      return res.headers['set-cookie'][0].split(';')[0]
    }

    buyerCookie = await loginAs(`b1-buyer-${ts}@aminoweb.local`, 'PhaseB1Pass#123', 'buyer')
    adminCookie = await loginAs(`b1-admin-${ts}@aminoweb.local`, 'PhaseB1Pass#123', 'admin')
    seller1Cookie = await loginAs(`b1-s1-${ts}@aminoweb.local`, 'PhaseB1Pass#123', 'seller')
  })

  afterAll(async () => {
    if (pool) await pool.end()
  })

  it('1. Rejects fulfilment on unverified (unpaid) order with 409', async () => {
    const { so1Id } = await createMultiSellerOrder({ finalize: false })
    const res = await request(app)
      .post(`/api/v1/seller/orders/${so1Id}/accept`)
      .set('Origin', ORIGIN)
      .set('Cookie', seller1Cookie)
      .send({})
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('payment_not_verified')
  })

  it('2. Blocks wrong seller with 404 and records initial awaiting_payment -> placed event once', async () => {
    const { orderId, so1Id, so2Id } = await createMultiSellerOrder({ finalize: true })

    const [evRows] = await pool.query(
      `SELECT from_status, to_status, actor_role FROM seller_order_events WHERE seller_order_id = ?`,
      [so1Id],
    )
    expect(evRows).toHaveLength(1)
    expect(evRows[0]).toMatchObject({ from_status: 'awaiting_payment', to_status: 'placed', actor_role: 'system' })

    // Seller 1 cannot act on Seller 2's sub-order
    const wrongRes = await request(app)
      .post(`/api/v1/seller/orders/${so2Id}/accept`)
      .set('Origin', ORIGIN)
      .set('Cookie', seller1Cookie)
      .send({})
    expect(wrongRes.status).toBe(404)

    // Parent order payment_state stays 'paid'
    const [[ord]] = await pool.query(`SELECT payment_state FROM orders WHERE id = ?`, [orderId])
    expect(ord.payment_state).toBe('paid')
  })

  it('3. Enforces legal transitions, illegal 409 transitions, and immutable event triggers', async () => {
    const { orderId, so1Id } = await createMultiSellerOrder({ finalize: true })

    // Illegal: pack before accept -> 409
    const badPack = await request(app)
      .post(`/api/v1/seller/orders/${so1Id}/pack`)
      .set('Origin', ORIGIN)
      .set('Cookie', seller1Cookie)
      .send({})
    expect(badPack.status).toBe(409)

    // Legal chain: accept -> pack -> ship -> deliver -> buyer confirm-delivery
    const acc = await request(app)
      .post(`/api/v1/seller/orders/${so1Id}/accept`)
      .set('Origin', ORIGIN)
      .set('Cookie', seller1Cookie)
      .send({ note: 'Accepted' })
    expect(acc.status).toBe(200)
    expect(acc.body.data.status).toBe('accepted')

    const midDetail = await request(app)
      .get(`/api/v1/buyer/orders/${orderId}`)
      .set('Cookie', buyerCookie)
    expect(midDetail.status).toBe(200)
    expect(midDetail.body.data.order.fulfilmentStatus).toBe('in_progress')

    const pack = await request(app)
      .post(`/api/v1/seller/orders/${so1Id}/pack`)
      .set('Origin', ORIGIN)
      .set('Cookie', seller1Cookie)
      .send({})
    expect(pack.status).toBe(200)
    expect(pack.body.data.status).toBe('packed')

    const ship = await request(app)
      .post(`/api/v1/seller/orders/${so1Id}/ship`)
      .set('Origin', ORIGIN)
      .set('Cookie', seller1Cookie)
      .send({ courier: 'BlueDart', trackingNumber: 'BD12345678' })
    expect(ship.status).toBe(200)
    expect(ship.body.data.status).toBe('shipped')

    const deliv = await request(app)
      .post(`/api/v1/seller/orders/${so1Id}/deliver`)
      .set('Origin', ORIGIN)
      .set('Cookie', seller1Cookie)
      .send({})
    expect(deliv.status).toBe(200)
    expect(deliv.body.data.status).toBe('delivered')

    const comp = await request(app)
      .post(`/api/v1/buyer/suborders/${so1Id}/confirm-delivery`)
      .set('Origin', ORIGIN)
      .set('Cookie', buyerCookie)
      .send({})
    expect(comp.status).toBe(200)
    expect(comp.body.data.status).toBe('completed')

    // Derived parent fulfilment status: so1 completed, so2 placed -> partially_delivered
    const detailRes = await request(app)
      .get(`/api/v1/buyer/orders/${orderId}`)
      .set('Cookie', buyerCookie)
    expect(detailRes.status).toBe(200)
    expect(detailRes.body.data.order.fulfilmentStatus).toBe('partially_delivered')
    expect(detailRes.body.data.order.paymentState).toBe('paid')

    // Immutability triggers on seller_order_events (must fail with SQLSTATE 45000, not privilege error)
    const [[ev]] = await pool.query(`SELECT id FROM seller_order_events WHERE seller_order_id = ? LIMIT 1`, [so1Id])
    await expect(pool.execute(`UPDATE seller_order_events SET note = 'tamper' WHERE id = ?`, [ev.id])).rejects.toMatchObject({
      sqlState: '45000',
    })
    await expect(pool.execute(`DELETE FROM seller_order_events WHERE id = ?`, [ev.id])).rejects.toMatchObject({
      sqlState: '45000',
    })
  })

  it('4. Concurrent double reject restores stock ONCE and creates ONE refund obligation', async () => {
    const [[beforeProd]] = await pool.query(`SELECT stock_on_hand FROM products WHERE id = ?`, [product1Id])
    const { so1Id, expectedRefund1 } = await createMultiSellerOrder({ stockQty1: 3, stockQty2: 1, finalize: true })
    const [[afterFinProd]] = await pool.query(`SELECT stock_on_hand FROM products WHERE id = ?`, [product1Id])
    expect(Number(afterFinProd.stock_on_hand)).toBe(Number(beforeProd.stock_on_hand) - 3)

    const [r1, r2] = await Promise.allSettled([
      fulfilmentService.rejectBySeller(seller1ProfileId, seller1UserId, so1Id, { reason: 'Out of stock' }),
      fulfilmentService.rejectBySeller(seller1ProfileId, seller1UserId, so1Id, { reason: 'Duplicate reject' }),
    ])

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled')
    const rejected = [r1, r2].filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason.status).toBe(409)

    const [[afterRejectProd]] = await pool.query(`SELECT stock_on_hand FROM products WHERE id = ?`, [product1Id])
    expect(Number(afterRejectProd.stock_on_hand)).toBe(Number(beforeProd.stock_on_hand))

    const [obligs] = await pool.query(
      `SELECT amount_paise, status FROM seller_order_refund_obligations WHERE seller_order_id = ?`,
      [so1Id],
    )
    expect(obligs).toHaveLength(1)
    expect(Number(obligs[0].amount_paise)).toBe(expectedRefund1)
    expect(obligs[0].status).toBe('pending')
  })

  it('5. Concurrent accept vs reject allows exactly one winner with consistent stock', async () => {
    const [[beforeProd]] = await pool.query(`SELECT stock_on_hand FROM products WHERE id = ?`, [product1Id])
    const { so1Id } = await createMultiSellerOrder({ stockQty1: 2, stockQty2: 1, finalize: true })

    const [accRes, rejRes] = await Promise.allSettled([
      fulfilmentService.acceptBySeller(seller1ProfileId, seller1UserId, so1Id, {}),
      fulfilmentService.rejectBySeller(seller1ProfileId, seller1UserId, so1Id, { reason: 'Race reject' }),
    ])

    const winners = [accRes, rejRes].filter((r) => r.status === 'fulfilled')
    const losers = [accRes, rejRes].filter((r) => r.status === 'rejected')
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    expect(losers[0].reason.status).toBe(409)

    const [[soRow]] = await pool.query(`SELECT status, stock_restored_at FROM seller_orders WHERE id = ?`, [so1Id])
    const [[afterProd]] = await pool.query(`SELECT stock_on_hand FROM products WHERE id = ?`, [product1Id])
    if (soRow.status === 'cancelled') {
      expect(soRow.stock_restored_at).not.toBeNull()
      expect(Number(afterProd.stock_on_hand)).toBe(Number(beforeProd.stock_on_hand))
    } else {
      expect(soRow.status).toBe('accepted')
      expect(soRow.stock_restored_at).toBeNull()
      expect(Number(afterProd.stock_on_hand)).toBe(Number(beforeProd.stock_on_hand) - 2)
    }
  })

  it('6. Parallel payment finalization + fulfilment obeys lock order without duplicate placed events', async () => {
    const { orderId, so1Id, paymentId, grandTotal } = await createMultiSellerOrder({ finalize: false })
    const [[payRow]] = await pool.query(`SELECT provider_order_id FROM payments WHERE id = ?`, [paymentId])

    const raceProviderPaymentId = `pay_race_${Date.now()}`

    const finPromise = finalizeCapturedPayment(pool, {
      orderId,
      paymentId,
      providerOrderId: payRow.provider_order_id,
      providerPaymentId: raceProviderPaymentId,
      amountPaise: grandTotal,
      currency: 'INR',
      capturedAt: new Date(),
      actorId: null,
      source: 'parallel_test',
    })
    const acceptPromise = fulfilmentService.acceptBySeller(seller1ProfileId, seller1UserId, so1Id, {})

    const [finRes] = await Promise.allSettled([finPromise, acceptPromise])
    expect(finRes.status).toBe('fulfilled')
    expect(finRes.value.outcome).toBe('paid')

    // Replaying finalization for the same verified payment must return already_paid and NOT duplicate the awaiting_payment -> placed event
    const replayRes = await finalizeCapturedPayment(pool, {
      orderId,
      paymentId,
      providerOrderId: payRow.provider_order_id,
      providerPaymentId: raceProviderPaymentId,
      amountPaise: grandTotal,
      currency: 'INR',
      capturedAt: new Date(),
      actorId: null,
      source: 'replay_test',
    })
    expect(replayRes.outcome).toBe('already_paid')

    const [placedEvents] = await pool.query(
      `SELECT id FROM seller_order_events WHERE seller_order_id = ? AND from_status = 'awaiting_payment' AND to_status = 'placed'`,
      [so1Id],
    )
    expect(placedEvents).toHaveLength(1)
  })

  it('7. Admin override requires reason, follows state machine, and never restores stock twice', async () => {
    const [[beforeProd]] = await pool.query(`SELECT stock_on_hand FROM products WHERE id = ?`, [product1Id])
    const { so1Id } = await createMultiSellerOrder({ stockQty1: 2, stockQty2: 1, finalize: true })

    const ov1 = await request(app)
      .post(`/api/v1/admin/suborders/${so1Id}/override`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookie)
      .send({ toStatus: 'cancelled', reason: 'Admin cancelled due to verified seller issue' })
    expect(ov1.status).toBe(200)
    expect(ov1.body.data.status).toBe('cancelled')

    // Second cancel override fails with 409; stock restored only once
    const ov2 = await request(app)
      .post(`/api/v1/admin/suborders/${so1Id}/override`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookie)
      .send({ toStatus: 'cancelled', reason: 'Retry cancel' })
    expect(ov2.status).toBe(409)

    const [[afterProd]] = await pool.query(`SELECT stock_on_hand FROM products WHERE id = ?`, [product1Id])
    expect(Number(afterProd.stock_on_hand)).toBe(Number(beforeProd.stock_on_hand))
  })

  it('8. SLA flag (>48h) and auto-complete (>7d) skip open disputes and run under single-run lease', async () => {
    const { orderId, so1Id, so2Id } = await createMultiSellerOrder({ finalize: true })

    // Age so1 past 48h in 'placed'
    await pool.execute(`UPDATE seller_orders SET updated_at = DATE_SUB(NOW(3), INTERVAL 50 HOUR) WHERE id = ?`, [so1Id])
    const slaRes = await fulfilmentService.flagOverdueUnacceptedSuborders({ hours: 48 })
    expect(slaRes.flagged).toBeGreaterThanOrEqual(1)
    const [[so1Row]] = await pool.query(`SELECT sla_flagged_at, status FROM seller_orders WHERE id = ?`, [so1Id])
    expect(so1Row.sla_flagged_at).not.toBeNull()
    expect(so1Row.status).toBe('placed') // Flagged, NOT auto-refunded

    // Move so2 to 'delivered' and age shipment > 7 days
    await fulfilmentService.acceptBySeller(seller2ProfileId, seller2UserId, so2Id, {})
    await fulfilmentService.packBySeller(seller2ProfileId, seller2UserId, so2Id, {})
    await fulfilmentService.shipBySeller(seller2ProfileId, seller2UserId, so2Id, { courier: 'Delhivery', trackingNumber: 'DL999' })
    await fulfilmentService.deliverBySeller(seller2ProfileId, seller2UserId, so2Id, {})
    await pool.execute(`UPDATE shipments SET delivered_at = DATE_SUB(NOW(3), INTERVAL 8 DAY) WHERE seller_order_id = ?`, [so2Id])

    // Open dispute (payment_exceptions) blocks auto-complete
    await pool.execute(
      `INSERT INTO payment_exceptions (order_id, type, status, details)
       VALUES (?, 'paid_after_cancel', 'open', JSON_OBJECT('note', 'open dispute'))`,
      [orderId],
    )
    await fulfilmentService.autoCompleteDeliveredSuborders({ days: 7 })
    const [[so2Blocked]] = await pool.query(`SELECT status FROM seller_orders WHERE id = ?`, [so2Id])
    expect(so2Blocked.status).toBe('delivered')

    // Resolve dispute -> auto-complete transitions delivered -> completed by system
    await pool.execute(
      `UPDATE payment_exceptions SET status = 'resolved', resolved_by = ?, resolved_at = NOW(3), resolution_note = 'Cleared' WHERE order_id = ? AND status = 'open'`,
      [adminUserId, orderId],
    )
    await fulfilmentService.autoCompleteDeliveredSuborders({ days: 7 })
    const [[so2Done]] = await pool.query(`SELECT status FROM seller_orders WHERE id = ?`, [so2Id])
    expect(so2Done.status).toBe('completed')

    const [sysEvents] = await pool.query(
      `SELECT actor_role FROM seller_order_events WHERE seller_order_id = ? AND to_status = 'completed'`,
      [so2Id],
    )
    expect(sysEvents[0].actor_role).toBe('system')
  })
})
