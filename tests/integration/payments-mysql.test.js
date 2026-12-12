import 'dotenv/config'
import crypto from 'node:crypto'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { buildDbSecurityOptions } from '../../src/config/db-security.js'
import { hashPassword } from '../../src/modules/auth/password.js'
import { upsertOpenPaymentException } from '../../src/modules/payments/payments.repository.js'

const TEST_DB_NAME = (process.env.TEST_DB_NAME || '').trim()
if (TEST_DB_NAME.toLowerCase() === 'aminoweb') {
  throw new Error('REFUSING TO RUN: TEST_DB_NAME must NOT target aminoweb. Configure a dedicated test database.')
}
const HAS_DEDICATED_TEST_DB = Boolean(TEST_DB_NAME)

const ORIGIN = 'http://127.0.0.1:5173'
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }
const KEY_ID = 'rzp_test_PhaseA1Test'
const KEY_SECRET = 'phase_a1_key_secret_999'
const WEBHOOK_SECRET = 'phase_a1_webhook_secret_999'

function signWebhook(rawBody) {
  return crypto.createHmac('sha256', WEBHOOK_SECRET).update(Buffer.from(rawBody, 'utf8')).digest('hex')
}

describe.skipIf(!HAS_DEDICATED_TEST_DB)('Phase A1 dedicated MySQL test-DB payment safety & exception suite', () => {
  let pool
  let app
  let adminCookie
  let buyerCookie
  let buyerUserId
  let adminUserId
  let sellerId
  let productId
  const mockState = {
    createOrderMode: 'ok',
    receiptLookupItems: [],
    orderPaymentsItems: [],
  }

  const ts = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`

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

    const adapter = {
      createOrder: vi.fn(async ({ amountPaise, receipt }) => {
        if (mockState.createOrderMode === 'timeout') {
          const err = new Error('Provider timeout')
          err.status = 502
          err.code = 'provider_unavailable'
          throw err
        }
        return { id: `order_rzp_${receipt}`, amount: amountPaise, currency: 'INR', receipt }
      }),
      fetchOrdersByReceipt: vi.fn(async () => ({ items: mockState.receiptLookupItems })),
      fetchOrderPayments: vi.fn(async (providerOrderId) => ({
        items: mockState.orderPaymentsItems.filter((p) => !p.order_id || p.order_id === providerOrderId),
      })),
      fetchPayment: vi.fn(async (pid) => ({
        id: pid,
        order_id: 'order_rzp_mock',
        status: 'captured',
        amount: 1500000,
        currency: 'INR',
        created_at: Math.floor(Date.now() / 1000),
      })),
      verifyPaymentSignature: ({ providerOrderId, providerPaymentId, signature }) => {
        const expected = crypto.createHmac('sha256', KEY_SECRET).update(`${providerOrderId}|${providerPaymentId}`).digest('hex')
        return expected === signature
      },
      verifyWebhookSignature: ({ rawBodyBuffer, signature }) => signWebhook(rawBodyBuffer.toString('utf8')) === signature,
    }

    app = createApp({
      pool,
      logger: quietLogger,
      serveFrontend: false,
      appOrigin: ORIGIN,
      paymentOptions: {
        env: {
          PAYMENT_PROVIDER: 'razorpay',
          PAYMENT_MODE: 'test',
          RAZORPAY_KEY_ID: KEY_ID,
          RAZORPAY_KEY_SECRET: KEY_SECRET,
          RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
        },
        adapterFactory: () => adapter,
      },
    })

    const hash = await hashPassword('SolarTest#2026')
    const [adm] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, role, status) VALUES (?, ?, 'Test Admin', 'admin', 'active')`,
      [`tdb-admin-${ts}@aminoweb.local`, hash],
    )
    adminUserId = adm.insertId

    const [buy] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, role, status) VALUES (?, ?, 'Test Buyer', 'buyer', 'active')`,
      [`tdb-buyer-${ts}@example.com`, hash],
    )
    buyerUserId = buy.insertId

    const [selU] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, role, status) VALUES (?, ?, 'Test Seller', 'seller', 'active')`,
      [`tdb-seller-${ts}@example.com`, hash],
    )
    const [sp] = await pool.execute(
      `INSERT INTO seller_profiles (user_id, store_name, store_slug, business_name, business_type, state_code, kyc_status, kyc_submission_version)
       VALUES (?, 'TDB Solar', ?, 'TDB Solar Pvt Ltd', 'private_limited', 'MH', 'approved', 1)`,
      [selU.insertId, `tdb-solar-${ts}`],
    )
    sellerId = sp.insertId

    await pool.execute(
      `INSERT INTO seller_categories (seller_id, category_id, status, approved_by, approved_at) VALUES (?, 1, 'approved', ?, NOW(3))`,
      [sellerId, adminUserId],
    )
    const [prod] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, sku, slug, title, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, 1, ?, ?, 'TDB Solar 550W', 'Dedicated test DB solar panel.', 1500000, 10, 0, 'approved', NOW(3))`,
      [sellerId, `TDB-${ts}`, `tdb-solar-${ts}`],
    )
    productId = prod.insertId

    const admLogin = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: `tdb-admin-${ts}@aminoweb.local`, password: 'SolarTest#2026', portal: 'admin' })
    expect(admLogin.status).toBe(200)
    expect(admLogin.headers['set-cookie']?.length).toBeGreaterThan(0)
    adminCookie = admLogin.headers['set-cookie'][0].split(';')[0]

    const buyLogin = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: `tdb-buyer-${ts}@example.com`, password: 'SolarTest#2026', portal: 'buyer' })
    expect(buyLogin.status).toBe(200)
    expect(buyLogin.headers['set-cookie']?.length).toBeGreaterThan(0)
    buyerCookie = buyLogin.headers['set-cookie'][0].split(';')[0]
  })

  afterAll(async () => {
    if (!pool) return
    if (buyerUserId) {
      await pool.query('DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE buyer_id = ?)', [buyerUserId])
      await pool.query('DELETE FROM carts WHERE buyer_id = ?', [buyerUserId])
      await pool.query('DELETE FROM sessions WHERE user_id IN (?, ?)', [buyerUserId, adminUserId])
    }
    await pool.end()
  })

  it('handles createOrder timeout -> empty receipt lookup (never recreates) -> receipt recovery & exception permissions', async () => {
    const [addr] = await pool.execute(
      `INSERT INTO addresses (buyer_id, label, recipient_name, phone, line1, city, state_code, pincode, is_default)
       VALUES (?, 'Home', 'Test Buyer', '9876543210', '1 Test St', 'Pune', 'MH', '411001', TRUE)`,
      [buyerUserId],
    )
    await request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', buyerCookie).send({ productId, quantity: 1 }).expect(201)
    const prev = await request(app).post('/api/v1/checkout/preview').set('Origin', ORIGIN).set('Cookie', buyerCookie).send({ addressId: addr.insertId }).expect(200)
    const ck = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', buyerCookie)
      .send({ addressId: addr.insertId, idempotencyKey: `tdb-idem-${ts}`, previewToken: prev.body.data.previewToken })
      .expect(201)
    const order = ck.body.data.order

    // 1. Timeout on createOrder -> uncertain_initiation exception opened
    mockState.createOrderMode = 'timeout'
    await request(app).post(`/api/v1/buyer/orders/${order.id}/payment/initiate`).set('Origin', ORIGIN).set('Cookie', buyerCookie).expect(502)

    // 2. Retry with empty receipt lookup -> returns 409 payment_being_verified and NEVER creates a second payment row
    mockState.receiptLookupItems = []
    await request(app).post(`/api/v1/buyer/orders/${order.id}/payment/initiate`).set('Origin', ORIGIN).set('Cookie', buyerCookie).expect(409)
    const [payRows] = await pool.query('SELECT id, status FROM payments WHERE order_id = ?', [order.id])
    expect(payRows).toHaveLength(1)
    expect(payRows[0].status).toBe('pending')

    // Buyer cannot access admin exceptions API -> 403
    await request(app).get('/api/v1/admin/payment-exceptions').set('Cookie', buyerCookie).expect(403)

    // 3. Receipt lookup finds matching order -> recovers provider_order_id cleanly
    const expectedReceipt = `${order.orderNo}-P${payRows[0].id}`
    mockState.receiptLookupItems = [{ id: `order_rzp_rec_${ts}`, receipt: expectedReceipt, amount: 1500000, currency: 'INR' }]
    const recInit = await request(app).post(`/api/v1/buyer/orders/${order.id}/payment/initiate`).set('Origin', ORIGIN).set('Cookie', buyerCookie).expect(200)
    expect(recInit.body.data.providerOrderId).toBe(`order_rzp_rec_${ts}`)

    // 4. Webhook without x-razorpay-event-id dedupes deterministically by sha256(rawBody)
    const capBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: `pay_tdb_${ts}`, order_id: `order_rzp_rec_${ts}`, amount: 1500000, currency: 'INR', status: 'captured' } } },
    })
    await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', signWebhook(capBody)).send(capBody).expect(200)
    const dupNoHdr = await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', signWebhook(capBody)).send(capBody).expect(200)
    expect(dupNoHdr.body.data.deduplicated).toBe(true)

    // 5. Paid order finalized once; open uncertain_initiation exception can now be resolved by admin
    const excs = await request(app).get('/api/v1/admin/payment-exceptions?status=open').set('Cookie', adminCookie).expect(200)
    expect(excs.body.data.items.length).toBeGreaterThanOrEqual(1)
    const excId = excs.body.data.items[0].id
    await request(app)
      .post(`/api/v1/admin/payment-exceptions/${excId}/resolve`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookie)
      .send({ resolutionNote: 'Recovered via receipt lookup and payment captured.' })
      .expect(200)
  })

  it('blocks duplicate open exceptions via COALESCE open_key, refuses resolve with unresolved funds, and runs recovery job safely in parallel', async () => {
    const [addr] = await pool.execute(
      `INSERT INTO addresses (buyer_id, label, recipient_name, phone, line1, city, state_code, pincode, is_default)
       VALUES (?, 'Work', 'Test Buyer', '9876543210', '2 Test St', 'Pune', 'MH', '411001', FALSE)`,
      [buyerUserId],
    )
    await request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', buyerCookie).send({ productId, quantity: 2 }).expect(201)
    const prev = await request(app).post('/api/v1/checkout/preview').set('Origin', ORIGIN).set('Cookie', buyerCookie).send({ addressId: addr.insertId }).expect(200)
    const ck = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', buyerCookie)
      .send({ addressId: addr.insertId, idempotencyKey: `tdb-rec-${ts}`, previewToken: prev.body.data.previewToken })
      .expect(201)
    const order = ck.body.data.order

    // 1. Insert same open exception twice with NULL provider IDs -> COALESCE open_key allows only 1 open row
    await upsertOpenPaymentException(pool, {
      orderId: order.id,
      paymentId: null,
      providerOrderId: null,
      providerPaymentId: null,
      type: 'uncertain_initiation',
      details: { attempt: 1 },
    })
    await upsertOpenPaymentException(pool, {
      orderId: order.id,
      paymentId: null,
      providerOrderId: null,
      providerPaymentId: null,
      type: 'uncertain_initiation',
      details: { attempt: 2 },
    })
    const [openDupCheck] = await pool.query(
      `SELECT id FROM payment_exceptions WHERE order_id = ? AND type = 'uncertain_initiation' AND status = 'open'`,
      [order.id],
    )
    expect(openDupCheck).toHaveLength(1)

    // 2. Initiate payment, backdate created_at by 20 mins, and trigger amount_mismatch via webhook -> resolve refused with 409
    mockState.createOrderMode = 'ok'
    const init = await request(app).post(`/api/v1/buyer/orders/${order.id}/payment/initiate`).set('Origin', ORIGIN).set('Cookie', buyerCookie).expect(200)
    const rzpOrdId = init.body.data.providerOrderId

    const mismatchBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: `pay_mis_${ts}`, order_id: rzpOrdId, amount: 100, currency: 'INR', status: 'captured' } } },
    })
    await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', signWebhook(mismatchBody)).send(mismatchBody).expect(200)

    const [misExc] = await pool.query(`SELECT id FROM payment_exceptions WHERE order_id = ? AND type = 'amount_mismatch'`, [order.id])
    expect(misExc).toHaveLength(1)
    await request(app)
      .post(`/api/v1/admin/payment-exceptions/${misExc[0].id}/resolve`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookie)
      .send({ resolutionNote: 'Trying to resolve before refund/finalization' })
      .expect(409)

    // 3. Create a fresh order & aged pending payment (>15m) and run recovery job twice & in parallel
    const [[prodBefore]] = await pool.query('SELECT stock_on_hand, reserved_qty FROM products WHERE id = ?', [productId])
    await pool.execute(
      `INSERT INTO orders (order_no, buyer_id, idempotency_key, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, tax_inclusive, grand_total_paise, payment_state)
       VALUES (?, ?, ?, ?, 'INR', 1500000, 0, TRUE, 1500000, 'pending')`,
      [`AW-REC-${ts}`, buyerUserId, `idem-aged-${ts}`, JSON.stringify({ recipientName: 'Test Buyer', phone: '9876543210', line1: '1 St', city: 'Pune', stateCode: 'MH', pincode: '411001' })],
    )
    const [[agedOrder]] = await pool.query(`SELECT id FROM orders WHERE order_no = ?`, [`AW-REC-${ts}`])
    const [soRes] = await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
       VALUES (?, ?, ?, 'awaiting_payment', 1500000, 0, 800, 120000, 1380000)`,
      [agedOrder.id, sellerId, `AW-REC-${ts}-S1`],
    )
    await pool.execute(
      `INSERT INTO order_items (seller_order_id, product_id, title_snapshot, sku_snapshot, unit_price_paise, tax_inclusive, quantity, line_total_paise)
       VALUES (?, ?, 'TDB Solar 550W', 'SKU', 1500000, TRUE, 1, 1500000)`,
      [soRes.insertId, productId],
    )
    await pool.execute(
      `INSERT INTO inventory_reservations (order_id, product_id, quantity, status, expires_at)
       VALUES (?, ?, 1, 'active', DATE_SUB(NOW(3), INTERVAL 20 MINUTE))`,
      [agedOrder.id, productId],
    )
    await pool.execute(`UPDATE products SET reserved_qty = reserved_qty + 1 WHERE id = ?`, [productId])
    await pool.execute(
      `INSERT INTO payments (order_id, provider, provider_order_id, amount_paise, currency, status, created_at)
       VALUES (?, 'razorpay', ?, 1500000, 'INR', 'pending', DATE_SUB(NOW(3), INTERVAL 20 MINUTE))`,
      [agedOrder.id, `order_aged_${ts}`],
    )

    mockState.orderPaymentsItems = [
      { id: `pay_aged_${ts}`, order_id: `order_aged_${ts}`, amount: 1500000, currency: 'INR', status: 'captured', created_at: Math.floor(Date.now() / 1000) },
    ]

    const [r1, r2] = await Promise.all([
      request(app).post('/api/v1/admin/payments/reconcile-pending').set('Origin', ORIGIN).set('Cookie', adminCookie),
      request(app).post('/api/v1/admin/payments/reconcile-pending').set('Origin', ORIGIN).set('Cookie', adminCookie),
    ])
    expect(r1.status).toBe(200)
    expect(r2.status).toBe(200)
    expect(r1.body.data.finalized + r2.body.data.finalized).toBe(1)

    // Sequential re-run sees 0 finalized
    const r3 = await request(app).post('/api/v1/admin/payments/reconcile-pending').set('Origin', ORIGIN).set('Cookie', adminCookie).expect(200)
    expect(r3.body.data.finalized).toBe(0)

    const [[prodAfter]] = await pool.query('SELECT stock_on_hand, reserved_qty FROM products WHERE id = ?', [productId])
    expect(prodAfter.stock_on_hand).toBe(prodBefore.stock_on_hand - 1)
    expect(prodAfter.reserved_qty).toBe(prodBefore.reserved_qty)
  })
})
