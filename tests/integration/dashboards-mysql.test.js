import 'dotenv/config'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { buildDbSecurityOptions } from '../../src/config/db-security.js'
import { getAdminSummary } from '../../src/modules/dashboards/dashboard.repository.js'
import { hashPassword } from '../../src/modules/auth/password.js'

const TEST_DB_NAME = (process.env.TEST_DB_NAME || '').trim()
if (TEST_DB_NAME.toLowerCase() === 'aminoweb') {
  throw new Error('REFUSING TO RUN: TEST_DB_NAME must NOT target aminoweb. Configure aminoweb_test.')
}
const HAS_DEDICATED_TEST_DB = Boolean(TEST_DB_NAME)

const ORIGIN = 'http://127.0.0.1:5173'
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }

describe.skipIf(!HAS_DEDICATED_TEST_DB)('Phase D1 dedicated MySQL dashboard APIs suite', () => {
  let pool
  let app
  let categoryId
  let buyerUserId
  let buyerCookie
  let adminCookie
  let seller1UserId
  let seller1ProfileId
  let seller1Cookie
  let seller2UserId
  let seller2ProfileId
  let seller2Cookie
  let product1Id
  let product2Id

  const ts = Date.now()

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

    app = createApp({ pool, logger: quietLogger })

    const pwHash = await hashPassword('PhaseD1Pass#123')
    const [catRows] = await pool.query(`SELECT id FROM categories WHERE active = 1 ORDER BY id ASC LIMIT 1`)
    categoryId = catRows[0].id

    const [bRes] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'buyer', 'active', 'D1 Buyer', NOW(3))`,
      [`d1-buyer-${ts}@aminoweb.local`, pwHash],
    )
    buyerUserId = bRes.insertId

    await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'admin', 'active', 'D1 Admin', NOW(3))`,
      [`d1-admin-${ts}@aminoweb.local`, pwHash],
    )

    const [s1u] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'seller', 'active', 'D1 Seller 1', NOW(3))`,
      [`d1-s1-${ts}@aminoweb.local`, pwHash],
    )
    seller1UserId = s1u.insertId

    const [s2u] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'seller', 'active', 'D1 Seller 2', NOW(3))`,
      [`d1-s2-${ts}@aminoweb.local`, pwHash],
    )
    seller2UserId = s2u.insertId

    const [sp1] = await pool.execute(
      `INSERT INTO seller_profiles (user_id, store_name, store_slug, business_name, business_type, state_code, kyc_status, kyc_submission_version)
       VALUES (?, ?, ?, ?, 'private_limited', 'MH', 'approved', 1)`,
      [seller1UserId, `D1 Store 1 ${ts}`, `d1-store-1-${ts}`, `D1 Store 1 Pvt Ltd ${ts}`],
    )
    seller1ProfileId = sp1.insertId

    const [sp2] = await pool.execute(
      `INSERT INTO seller_profiles (user_id, store_name, store_slug, business_name, business_type, state_code, kyc_status, kyc_submission_version)
       VALUES (?, ?, ?, ?, 'private_limited', 'GJ', 'approved', 1)`,
      [seller2UserId, `D1 Store 2 ${ts}`, `d1-store-2-${ts}`, `D1 Store 2 Pvt Ltd ${ts}`],
    )
    seller2ProfileId = sp2.insertId

    const [p1] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, 'D1 test panel', 100000, 3, 0, 'approved', NOW(3))`,
      [seller1ProfileId, categoryId, `D1 Panel ${ts}`, `d1-panel-${ts}`, `D1-P1-${ts}`],
    )
    product1Id = p1.insertId

    const [p2] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, 'D1 test inverter', 200000, 20, 0, 'approved', NOW(3))`,
      [seller2ProfileId, categoryId, `D1 Inverter ${ts}`, `d1-inv-${ts}`, `D1-P2-${ts}`],
    )
    product2Id = p2.insertId

    async function loginAs(email, password, portal) {
      const res = await request(app).post('/api/v1/auth/login').set('Origin', ORIGIN).send({ email, password, portal })
      expect(res.status).toBe(200)
      expect(res.headers['set-cookie']?.length).toBeGreaterThan(0)
      return res.headers['set-cookie'][0].split(';')[0]
    }

    buyerCookie = await loginAs(`d1-buyer-${ts}@aminoweb.local`, 'PhaseD1Pass#123', 'buyer')
    adminCookie = await loginAs(`d1-admin-${ts}@aminoweb.local`, 'PhaseD1Pass#123', 'admin')
    seller1Cookie = await loginAs(`d1-s1-${ts}@aminoweb.local`, 'PhaseD1Pass#123', 'seller')
    seller2Cookie = await loginAs(`d1-s2-${ts}@aminoweb.local`, 'PhaseD1Pass#123', 'seller')
  })

  afterAll(async () => {
    if (pool) await pool.end()
  })

  it('1. Enforces role scoping (401/403) and returns clean zeros when empty', async () => {
    const unauth = await request(app).get('/api/v1/admin/dashboard/summary')
    expect(unauth.status).toBe(401)

    const buyerToSeller = await request(app).get('/api/v1/seller/dashboard/summary').set('Cookie', buyerCookie)
    expect(buyerToSeller.status).toBe(403)

    const sellerToAdmin = await request(app).get('/api/v1/admin/dashboard/summary').set('Cookie', seller1Cookie)
    expect(sellerToAdmin.status).toBe(403)

    const s2Empty = await request(app).get('/api/v1/seller/dashboard/summary?range=7d').set('Cookie', seller2Cookie)
    expect(s2Empty.status).toBe(200)
    expect(s2Empty.body.data.gmvPaise).toBe(0)
    expect(s2Empty.body.data.pendingEarningsPaise).toBe(0)
    expect(s2Empty.body.data.deliveredEarningsPaise).toBe(0)
    expect(s2Empty.body.data.availableEarningsPaise).toBeUndefined()

    const s2Series = await request(app).get('/api/v1/seller/dashboard/sales-series?range=7d').set('Cookie', seller2Cookie)
    expect(s2Series.status).toBe(200)
    expect(s2Series.body.data.timezone).toBe('Asia/Kolkata')
    expect(s2Series.body.data.series).toHaveLength(7)
    expect(s2Series.body.data.series.every((d) => d.gmvPaise === 0)).toBe(true)

    const buyerEmpty = await request(app).get('/api/v1/buyer/dashboard/summary?range=30d').set('Cookie', buyerCookie)
    expect(buyerEmpty.status).toBe(200)
    expect(buyerEmpty.body.data.activeShipments).toBe(0)
    expect(buyerEmpty.body.data.ordersByPaymentState).toEqual([])
  })

  it('2. Counts only paid orders, excludes cancelled & pending-refund sub-orders, reconciles GMV, and scopes sellers', async () => {
    const [adm7Before, adm30Before] = await Promise.all([
      getAdminSummary(pool, { days: 7 }),
      getAdminSummary(pool, { days: 30 }),
    ])

    // 1) Recent paid order (2 days ago): Seller 1 (delivered, 100000 + 5000 = 105000 GMV, 5000 comm, 95000 earn),
    //    Seller 2 (placed, 200000 GMV, 10000 comm, 190000 earn)
    const [oPaid] = await pool.execute(
      `INSERT INTO orders (order_no, buyer_id, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, grand_total_paise, payment_state, idempotency_key, created_at)
       VALUES (?, ?, '{}', 'INR', 300000, 5000, 305000, 'paid', ?, DATE_SUB(NOW(3), INTERVAL 2 DAY))`,
      [`AW-D1-PAID-${ts}`, buyerUserId, `d1-paid-${ts}`],
    )
    await pool.execute(
      `INSERT INTO payments (order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, captured_at)
       VALUES (?, 'razorpay', ?, ?, 305000, 'INR', 'paid', DATE_SUB(NOW(3), INTERVAL 2 DAY))`,
      [oPaid.insertId, `ord_d1_1_${ts}`, `pay_d1_1_${ts}`],
    )
    const [so1] = await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise, created_at)
       VALUES (?, ?, ?, 'delivered', 100000, 5000, 500, 5000, 95000, DATE_SUB(NOW(3), INTERVAL 2 DAY))`,
      [oPaid.insertId, seller1ProfileId, `AW-D1-PAID-${ts}-S1`],
    )
    const [so2] = await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise, created_at)
       VALUES (?, ?, ?, 'placed', 200000, 0, 500, 10000, 190000, DATE_SUB(NOW(3), INTERVAL 2 DAY))`,
      [oPaid.insertId, seller2ProfileId, `AW-D1-PAID-${ts}-S2`],
    )
    await pool.execute(
      `INSERT INTO order_items (seller_order_id, product_id, title_snapshot, sku_snapshot, unit_price_paise, quantity, line_total_paise)
       VALUES (?, ?, 'D1 Panel', 'D1-P1', 100000, 1, 100000), (?, ?, 'D1 Inverter', 'D1-P2', 200000, 1, 200000)`,
      [so1.insertId, product1Id, so2.insertId, product2Id],
    )

    // 2) Paid order with a cancelled sub-order + pending refund obligation (must be excluded from GMV & earnings)
    const [oCanc] = await pool.execute(
      `INSERT INTO orders (order_no, buyer_id, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, grand_total_paise, payment_state, idempotency_key)
       VALUES (?, ?, '{}', 'INR', 100000, 0, 100000, 'paid', ?)`,
      [`AW-D1-CANC-${ts}`, buyerUserId, `d1-canc-${ts}`],
    )
    await pool.execute(
      `INSERT INTO payments (order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, captured_at)
       VALUES (?, 'razorpay', ?, ?, 100000, 'INR', 'paid', NOW(3))`,
      [oCanc.insertId, `ord_d1_2_${ts}`, `pay_d1_2_${ts}`],
    )
    const [soCanc] = await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
       VALUES (?, ?, ?, 'cancelled', 100000, 0, 500, 5000, 95000)`,
      [oCanc.insertId, seller1ProfileId, `AW-D1-CANC-${ts}-S1`],
    )
    await pool.execute(
      `INSERT INTO seller_order_refund_obligations (seller_order_id, order_id, amount_paise, status, reason)
       VALUES (?, ?, 100000, 'pending', 'Seller rejected')`,
      [soCanc.insertId, oCanc.insertId],
    )

    // 3) Unpaid & simulated orders (must NOT count toward revenue)
    const [oSim] = await pool.execute(
      `INSERT INTO orders (order_no, buyer_id, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, grand_total_paise, payment_state, idempotency_key)
       VALUES (?, ?, '{}', 'INR', 500000, 0, 500000, 'simulated', ?)`,
      [`AW-D1-SIM-${ts}`, buyerUserId, `d1-sim-${ts}`],
    )
    await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
       VALUES (?, ?, ?, 'placed', 500000, 0, 500, 25000, 475000)`,
      [oSim.insertId, seller1ProfileId, `AW-D1-SIM-${ts}-S1`],
    )

    // 4) Older paid order (20 days ago) — included in 30d, excluded in 7d
    const [oOld] = await pool.execute(
      `INSERT INTO orders (order_no, buyer_id, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, grand_total_paise, payment_state, idempotency_key, created_at)
       VALUES (?, ?, '{}', 'INR', 100000, 0, 100000, 'paid', ?, DATE_SUB(NOW(3), INTERVAL 20 DAY))`,
      [`AW-D1-OLD-${ts}`, buyerUserId, `d1-old-${ts}`],
    )
    await pool.execute(
      `INSERT INTO payments (order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, captured_at)
       VALUES (?, 'razorpay', ?, ?, 100000, 'INR', 'paid', DATE_SUB(NOW(3), INTERVAL 20 DAY))`,
      [oOld.insertId, `ord_d1_3_${ts}`, `pay_d1_3_${ts}`],
    )
    await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise, created_at)
       VALUES (?, ?, ?, 'accepted', 100000, 0, 500, 5000, 95000, DATE_SUB(NOW(3), INTERVAL 20 DAY))`,
      [oOld.insertId, seller1ProfileId, `AW-D1-OLD-${ts}-S1`],
    )

    // Check 7d reconciliation: Admin GMV === Seller1 GMV + Seller2 GMV
    const [adm7, s1_7, s2_7] = await Promise.all([
      request(app).get('/api/v1/admin/dashboard/summary?range=7d').set('Cookie', adminCookie),
      request(app).get('/api/v1/seller/dashboard/summary?range=7d').set('Cookie', seller1Cookie),
      request(app).get('/api/v1/seller/dashboard/summary?range=7d').set('Cookie', seller2Cookie),
    ])

    expect(adm7.status).toBe(200)
    expect(s1_7.status).toBe(200)
    expect(s2_7.status).toBe(200)

    expect(s1_7.body.data.gmvPaise).toBe(105000)
    expect(s1_7.body.data.deliveredEarningsPaise).toBe(95000)
    expect(s1_7.body.data.pendingEarningsPaise).toBe(0)

    expect(s2_7.body.data.gmvPaise).toBe(200000)
    expect(s2_7.body.data.pendingEarningsPaise).toBe(190000)
    expect(s2_7.body.data.deliveredEarningsPaise).toBe(0)
    expect(s2_7.body.data.ordersToAccept).toBe(1)

    expect(adm7.body.data.gmvPaise - adm7Before.gmvPaise).toBe(s1_7.body.data.gmvPaise + s2_7.body.data.gmvPaise)
    expect(adm7.body.data.commissionEarnedPaise - adm7Before.commissionEarnedPaise).toBe(15000)

    // Check 30d includes the 20-day-old paid order for Seller 1
    const [adm30, s1_30] = await Promise.all([
      request(app).get('/api/v1/admin/dashboard/summary?range=30d').set('Cookie', adminCookie),
      request(app).get('/api/v1/seller/dashboard/summary?range=30d').set('Cookie', seller1Cookie),
    ])
    expect(s1_30.body.data.gmvPaise).toBe(205000)
    expect(s1_30.body.data.pendingEarningsPaise).toBe(95000)
    expect(s1_30.body.data.deliveredEarningsPaise).toBe(95000)
    expect(adm30.body.data.gmvPaise - adm30Before.gmvPaise).toBe(405000)

    // Seller scoping on best-products and low-stock
    const s1Best = await request(app).get('/api/v1/seller/dashboard/best-products?range=7d').set('Cookie', seller1Cookie)
    expect(s1Best.status).toBe(200)
    expect(s1Best.body.data.products.map((p) => p.productId)).toEqual([product1Id])

    const s1Low = await request(app).get('/api/v1/seller/dashboard/low-stock').set('Cookie', seller1Cookie)
    expect(s1Low.status).toBe(200)
    expect(s1Low.body.data.products.map((p) => p.productId)).toEqual([product1Id])

    // Admin recent-activity exposes NO details JSON
    await pool.execute(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, redacted_metadata)
       VALUES (?, 'd1_test_action', 'order', ?, JSON_OBJECT('secretNote', 'must_not_leak'))`,
      [seller1UserId, oPaid.insertId],
    )
    const act = await request(app).get('/api/v1/admin/dashboard/recent-activity').set('Cookie', adminCookie)
    expect(act.status).toBe(200)
    expect(act.body.data.items.length).toBeGreaterThanOrEqual(1)
    expect(Object.keys(act.body.data.items[0]).sort()).toEqual(['action', 'actorRole', 'createdAt', 'entityType'])
  })
})
