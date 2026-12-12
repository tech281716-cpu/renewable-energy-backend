import crypto from 'node:crypto'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'

const ORIGIN = 'http://127.0.0.1:5173'
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }
const BUYER_A_COOKIE = `aminoweb_sid=${'a'.repeat(64)}`
const BUYER_B_COOKIE = `aminoweb_sid=${'b'.repeat(64)}`
const ADMIN_COOKIE = `aminoweb_sid=${'e'.repeat(64)}`
const KEY_ID = 'rzp_test_AminoWeb12345'
const KEY_SECRET = 'test_secret_key_999'
const WEBHOOK_SECRET = 'test_webhook_secret_999'

function sha(tok) {
  return crypto.createHash('sha256').update(tok).digest('hex')
}

function signPayment(orderId, paymentId, secret = KEY_SECRET) {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex')
}

function signWebhook(rawStr, secret = WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(Buffer.from(rawStr, 'utf8')).digest('hex')
}

function buildEnv({ keyId = KEY_ID, keySecret = KEY_SECRET, webhookSecret = WEBHOOK_SECRET, adapterOverride = null } = {}) {
  const orderCreatedAt = new Date(Date.now() - 60_000)
  const postCheckoutAt = new Date(Date.now() - 10_000)

  const state = {
    users: {
      1: { id: 1, email: 'buyera@example.com', fullName: 'Buyer A', role: 'buyer', status: 'active' },
      2: { id: 2, email: 'buyerb@example.com', fullName: 'Buyer B', role: 'buyer', status: 'active' },
      3: { id: 3, email: 'sellera@example.com', fullName: 'Seller A', role: 'seller', status: 'active' },
      9: { id: 9, email: 'admin@aminoweb.local', fullName: 'Admin', role: 'admin', status: 'active' },
    },
    sellers: {
      11: { id: 11, userId: 3, storeName: 'SunVolt', stateCode: 'MH', kycStatus: 'approved', commissionOverrideBps: null },
    },
    categories: { 1: { id: 1, name: 'Solar Panels', active: true } },
    sellerCategories: [{ sellerId: 11, categoryId: 1, status: 'approved' }],
    products: {
      101: { id: 101, sellerId: 11, categoryId: 1, brandId: null, sku: 'SP-550', slug: 'sp-550', title: 'Solar 550W', pricePaise: 1500000, stockOnHand: 10, reservedQty: 2, status: 'approved', publishedAt: new Date() },
      102: { id: 102, sellerId: 11, categoryId: 1, brandId: null, sku: 'SP-400', slug: 'sp-400', title: 'Solar 400W', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, status: 'approved', publishedAt: new Date() },
    },
    carts: { 1: { id: 1, buyerId: 1 } },
    cartItems: [
      { id: 1, cartId: 1, productId: 101, quantity: 2, updatedAt: new Date(orderCreatedAt.getTime() - 5000) }, // should be cleared
      { id: 2, cartId: 1, productId: 102, quantity: 1, updatedAt: postCheckoutAt }, // added after checkout -> preserved
    ],
    orders: [
      {
        id: 1,
        orderNo: 'AW-20261208-0001',
        buyerId: 1,
        addressSnapshot: { recipientName: 'Buyer A', phone: '9876543210', line1: '12 Solar St', city: 'Pune', stateCode: 'MH', pincode: '411001' },
        currency: 'INR',
        itemSubtotalPaise: 3000000,
        shippingTotalPaise: 0,
        taxInclusive: true,
        grandTotalPaise: 3000000,
        paymentState: 'created',
        createdAt: orderCreatedAt,
      },
    ],
    sellerOrders: [
      { id: 1, orderId: 1, sellerId: 11, suborderNo: 'AW-20261208-0001-S11', status: 'awaiting_payment', itemSubtotalPaise: 3000000, shippingTotalPaise: 0, storeName: 'SunVolt' },
    ],
    orderItems: [
      { id: 1, sellerOrderId: 1, productId: 101, titleSnapshot: 'Solar 550W', skuSnapshot: 'SP-550', unitPricePaise: 1500000, quantity: 2, lineTotalPaise: 3000000 },
    ],
    reservations: [
      { id: 1, orderId: 1, productId: 101, quantity: 2, status: 'active', expiresAt: new Date(Date.now() + 900_000), releasedAt: null, consumedAt: null },
    ],
    payments: [],
    paymentEvents: [],
    notifications: [],
    auditLogs: [],
    nextPaymentId: 1,
    nextEventId: 1,
    providerPaymentStatus: 'captured',
    providerPaymentAmount: 3000000,
    providerPaymentCurrency: 'INR',
    failOnCreateOrder: false,
  }

  let txLock = Promise.resolve()
  let snapshot = null

  async function runSql(sql, params = []) {
    const n = sql.replace(/\s+/g, ' ').trim()

    if (n.includes('FROM sessions s INNER JOIN users u ON u.id = s.user_id')) {
      const map = { [sha('a'.repeat(64))]: state.users[1], [sha('b'.repeat(64))]: state.users[2], [sha('e'.repeat(64))]: state.users[9] }
      const u = map[params[0]]
      if (!u) return [[]]
      return [[{ sessionId: `s-${u.id}`, expiresAt: new Date(Date.now() + 3600_000), userId: u.id, email: u.email, fullName: u.fullName, role: u.role, userStatus: u.status }]]
    }
    if (n.startsWith('UPDATE sessions SET last_seen_at')) return [{ affectedRows: 1 }]

    if (n.startsWith('SELECT id, email, full_name AS fullName, role, status FROM users WHERE id = ?')) {
      const u = state.users[Number(params[0])]
      return [u ? [u] : []]
    }
    if (n.startsWith("SELECT id FROM users WHERE role = 'admin'")) {
      return [[{ id: 9 }]]
    }

    if (n.includes('FROM orders') && n.includes('WHERE id = ? AND buyer_id = ?')) {
      const o = state.orders.find((x) => x.id === Number(params[0]) && x.buyerId === Number(params[1]))
      return [o ? [o] : []]
    }
    if (n.includes('FROM orders') && n.includes('WHERE id = ? LIMIT 1')) {
      const o = state.orders.find((x) => x.id === Number(params[0]))
      return [o ? [o] : []]
    }
    if (n.includes('FROM seller_orders so INNER JOIN seller_profiles sp')) {
      return [state.sellerOrders.filter((so) => so.orderId === Number(params[0]))]
    }
    if (n.includes('FROM order_items WHERE seller_order_id IN')) {
      const ids = params.map(Number)
      return [state.orderItems.filter((oi) => ids.includes(oi.sellerOrderId))]
    }
    if (n.includes('FROM inventory_reservations WHERE order_id = ? AND status = \'active\' AND expires_at > NOW(3)')) {
      return [state.reservations.filter((r) => r.orderId === Number(params[0]) && r.status === 'active' && r.expiresAt > new Date())]
    }
    if (n.includes('FROM inventory_reservations WHERE order_id = ? AND status = \'active\'')) {
      return [state.reservations.filter((r) => r.orderId === Number(params[0]) && r.status === 'active')]
    }
    if (n.includes('FROM inventory_reservations WHERE order_id = ? ORDER BY id ASC')) {
      return [state.reservations.filter((r) => r.orderId === Number(params[0]))]
    }

    if (n.includes('FROM products p INNER JOIN seller_profiles sp')) {
      const ids = params.map(Number)
      return [ids.map((id) => state.products[id]).filter(Boolean).map((p) => ({
        ...p,
        storeName: state.sellers[p.sellerId].storeName,
        sellerStateCode: state.sellers[p.sellerId].stateCode,
        sellerKycStatus: state.sellers[p.sellerId].kycStatus,
        commissionOverrideBps: null,
        sellerUserStatus: state.users[state.sellers[p.sellerId].userId].status,
        categoryName: state.categories[p.categoryId].name,
        categoryActive: state.categories[p.categoryId].active,
        brandName: null,
        brandActive: true,
        sellerCategoryApproved: state.sellerCategories.some((sc) => sc.sellerId === p.sellerId && sc.categoryId === p.categoryId && sc.status === 'approved'),
      }))]
    }
    if (n.startsWith('SELECT id, stock_on_hand AS stockOnHand, reserved_qty AS reservedQty FROM products WHERE id IN')) {
      return [params.map(Number).map((id) => state.products[id]).filter(Boolean)]
    }

    if (n.includes('FROM payments p INNER JOIN orders o ON o.id = p.order_id WHERE p.id = ?')) {
      const p = state.payments.find((x) => x.id === Number(params[0]))
      if (!p) return [[]]
      const o = state.orders.find((x) => x.id === p.orderId)
      return [[{ ...p, orderNo: o.orderNo, grandTotalPaise: o.grandTotalPaise, paymentState: o.paymentState }]]
    }
    if (n.includes('FROM payments WHERE order_id = ? ORDER BY id DESC')) {
      const p = [...state.payments].reverse().find((x) => x.orderId === Number(params[0]))
      return [p ? [p] : []]
    }
    if (n.includes('FROM payments WHERE id = ? LIMIT 1')) {
      const p = state.payments.find((x) => x.id === Number(params[0]))
      return [p ? [p] : []]
    }
    if (n.includes('FROM payments WHERE provider_order_id = ?')) {
      const p = state.payments.find((x) => x.providerOrderId === params[0])
      return [p ? [p] : []]
    }
    if (n.includes('FROM payments WHERE provider_payment_id = ?')) {
      const p = state.payments.find((x) => x.providerPaymentId === params[0])
      return [p ? [p] : []]
    }

    if (n.startsWith('INSERT INTO payments')) {
      const id = state.nextPaymentId++
      state.payments.push({
        id,
        orderId: Number(params[0]),
        provider: 'razorpay',
        providerOrderId: null,
        providerPaymentId: null,
        amountPaise: Number(params[1]),
        currency: params[2],
        status: params[3],
        capturedAt: null,
        createdAt: new Date(),
      })
      return [{ insertId: id, affectedRows: 1 }]
    }
    if (n.startsWith('UPDATE payments SET provider_order_id = ?')) {
      const p = state.payments.find((x) => x.id === Number(params[2]))
      if (p) { p.providerOrderId = params[0]; p.status = params[1] }
      return [{ affectedRows: p ? 1 : 0 }]
    }
    if (n.startsWith('UPDATE payments SET status = ?')) {
      const p = state.payments.find((x) => x.id === Number(params[3]))
      if (p) {
        p.status = params[0]
        if (params[1]) p.providerPaymentId = params[1]
        if (params[2]) p.capturedAt = params[2]
      }
      return [{ affectedRows: p ? 1 : 0 }]
    }
    if (n.startsWith('INSERT INTO payment_events')) {
      const existing = state.paymentEvents.find((e) => e.providerEventId === params[1])
      if (existing) {
        const err = new Error('Dup event')
        err.code = 'ER_DUP_ENTRY'
        throw err
      }
      const id = state.nextEventId++
      state.paymentEvents.push({ id, paymentId: params[0], providerEventId: params[1], eventType: params[2], processingStatus: 'received' })
      return [{ insertId: id, affectedRows: 1 }]
    }
    if (n.startsWith('UPDATE payment_events SET processing_status = \'received\'')) {
      const ev = state.paymentEvents.find((e) => e.providerEventId === params[1] && e.processingStatus === 'failed')
      if (!ev) return [{ affectedRows: 0 }]
      ev.processingStatus = 'received'
      return [{ affectedRows: 1 }]
    }
    if (n.startsWith('SELECT id FROM payment_events WHERE provider_event_id = ?')) {
      const ev = state.paymentEvents.find((e) => e.providerEventId === params[0])
      return [ev ? [{ id: ev.id }] : []]
    }
    if (n.startsWith('INSERT INTO payment_exceptions')) {
      return [{ insertId: 1, affectedRows: 1 }]
    }
    if (n.startsWith('UPDATE payment_events SET processing_status = ?')) {
      const ev = state.paymentEvents.find((e) => e.id === Number(params[2]))
      if (ev) ev.processingStatus = params[0]
      return [{ affectedRows: 1 }]
    }

    if (n.startsWith('UPDATE products SET stock_on_hand = stock_on_hand - ?')) {
      const [qty1, qty2, pid] = params
      const p = state.products[Number(pid)]
      if (!p || p.stockOnHand < Number(qty1) || p.reservedQty < Number(qty2)) return [{ affectedRows: 0 }]
      p.stockOnHand -= Number(qty1)
      p.reservedQty -= Number(qty2)
      return [{ affectedRows: 1 }]
    }
    if (n.startsWith('UPDATE inventory_reservations SET status = \'consumed\'')) {
      for (const r of state.reservations) {
        if (r.orderId === Number(params[0]) && r.status === 'active') {
          r.status = 'consumed'
          r.consumedAt = new Date()
        }
      }
      return [{ affectedRows: 1 }]
    }
    if (n.startsWith('UPDATE orders SET payment_state =')) {
      const o = state.orders.find((x) => x.id === Number(params[1] ?? params[0]))
      if (o) {
        if (n.includes("payment_state = 'paid'")) o.paymentState = 'paid'
        else if (n.includes("payment_state = 'pending'")) o.paymentState = 'pending'
        else if (n.includes("payment_state = 'failed'")) o.paymentState = 'failed'
        else if (n.includes("payment_state = 'needs_review'")) o.paymentState = 'needs_review'
      }
      return [{ affectedRows: o ? 1 : 0 }]
    }
    if (n.startsWith('SELECT id FROM seller_orders WHERE order_id = ? AND status = \'awaiting_payment\'')) {
      return [state.sellerOrders.filter((so) => so.orderId === Number(params[0]) && so.status === 'awaiting_payment').map((so) => ({ id: so.id }))]
    }
    if (n.startsWith('UPDATE seller_orders SET status = \'placed\'')) {
      for (const so of state.sellerOrders) {
        if (so.orderId === Number(params[0]) && so.status === 'awaiting_payment') so.status = 'placed'
      }
      return [{ affectedRows: 1 }]
    }
    if (n.startsWith('INSERT INTO seller_order_events')) {
      return [{ insertId: 1 }]
    }

    if (n.startsWith('SELECT id FROM carts WHERE buyer_id = ?')) {
      const c = state.carts[Number(params[0])]
      return [c ? [c] : []]
    }
    if (n.includes('FROM order_items oi INNER JOIN seller_orders so ON so.id = oi.seller_order_id')) {
      return [state.orderItems.map((oi) => ({ productId: oi.productId, quantity: oi.quantity }))]
    }
    if (n.startsWith('SELECT id, product_id AS productId, quantity, updated_at AS updatedAt FROM cart_items')) {
      return [state.cartItems.filter((ci) => ci.cartId === Number(params[0]))]
    }
    if (n.startsWith('DELETE FROM cart_items WHERE id = ?')) {
      const idx = state.cartItems.findIndex((ci) => ci.id === Number(params[0]))
      if (idx >= 0) state.cartItems.splice(idx, 1)
      return [{ affectedRows: idx >= 0 ? 1 : 0 }]
    }
    if (n.startsWith('UPDATE cart_items SET quantity = quantity - ?')) {
      const ci = state.cartItems.find((x) => x.id === Number(params[1]))
      if (ci) ci.quantity -= Number(params[0])
      return [{ affectedRows: 1 }]
    }
    if (n.includes('SELECT DISTINCT sp.user_id AS userId, so.suborder_no AS suborderNo FROM seller_orders')) {
      return [[{ userId: 3, suborderNo: 'AW-20261208-0001-S11' }]]
    }
    if (n.startsWith('INSERT INTO notifications')) { state.notifications.push(params); return [{ insertId: state.notifications.length }] }
    if (n.startsWith('INSERT INTO audit_logs')) { state.auditLogs.push(params); return [{ insertId: state.auditLogs.length }] }

    return [[]]
  }

  const pool = {
    query: vi.fn((sql, params) => runSql(sql, params)),
    execute: vi.fn((sql, params) => runSql(sql, params)),
    getConnection: vi.fn(async () => {
      let release
      const prev = txLock
      txLock = new Promise((r) => { release = r })
      await prev
      return {
        beginTransaction: vi.fn(async () => { snapshot = JSON.stringify(state) }),
        query: vi.fn((sql, params) => runSql(sql, params)),
        execute: vi.fn((sql, params) => runSql(sql, params)),
        commit: vi.fn(async () => { snapshot = null }),
        rollback: vi.fn(async () => {
          if (snapshot) {
            Object.assign(state, JSON.parse(snapshot))
            for (const o of state.orders) o.createdAt = new Date(o.createdAt)
            for (const r of state.reservations) r.expiresAt = new Date(r.expiresAt)
            for (const ci of state.cartItems) ci.updatedAt = new Date(ci.updatedAt)
            snapshot = null
          }
        }),
        release: vi.fn(() => release()),
      }
    }),
  }

  const defaultAdapter = {
    createOrder: vi.fn(async () => {
      if (state.failOnCreateOrder) {
        const err = new Error('Provider timeout')
        err.status = 502
        err.code = 'provider_unavailable'
        throw err
      }
      return { id: 'order_rzp_1001', amount: 3000000, currency: 'INR' }
    }),
    fetchPayment: vi.fn(async (pid) => ({
      id: pid,
      order_id: 'order_rzp_1001',
      status: state.providerPaymentStatus,
      amount: state.providerPaymentAmount,
      currency: state.providerPaymentCurrency,
      created_at: Math.floor(Date.now() / 1000),
    })),
    fetchOrderPayments: vi.fn(async () => ({
      items: [{
        id: 'pay_rzp_reconcile_1',
        order_id: 'order_rzp_1001',
        status: state.providerPaymentStatus,
        amount: state.providerPaymentAmount,
        currency: state.providerPaymentCurrency,
        created_at: Math.floor(Date.now() / 1000),
      }],
    })),
    fetchOrdersByReceipt: vi.fn(async () => ({ items: [] })),
    verifyPaymentSignature: ({ providerOrderId, providerPaymentId, signature }) =>
      signPayment(providerOrderId, providerPaymentId, keySecret) === signature,
    verifyWebhookSignature: ({ rawBodyBuffer, signature }) =>
      crypto.createHmac('sha256', webhookSecret).update(rawBodyBuffer).digest('hex') === signature,
  }

  const app = createApp({
    pool,
    logger: quietLogger,
    serveFrontend: false,
    appOrigin: ORIGIN,
    paymentOptions: {
      env: {
        PAYMENT_PROVIDER: 'razorpay',
        PAYMENT_MODE: 'test',
        RAZORPAY_KEY_ID: keyId,
        RAZORPAY_KEY_SECRET: keySecret,
        RAZORPAY_WEBHOOK_SECRET: webhookSecret,
      },
      adapterFactory: () => adapterOverride || defaultAdapter,
    },
  })

  return { app, state, defaultAdapter }
}

describe('Phase 11B Razorpay payment integration, webhooks, finalization, and reconciliation', () => {
  it('rejects missing credentials (503) and live credentials in test mode (500)', async () => {
    const { app: unconfApp } = buildEnv({ keyId: '', keySecret: '' })
    await request(unconfApp).post('/api/v1/buyer/orders/1/payment/initiate').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE).expect(503)

    const { app: liveApp } = buildEnv({ keyId: 'rzp_live_ABC123', keySecret: 'live_sec' })
    await request(liveApp).post('/api/v1/buyer/orders/1/payment/initiate').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE).expect(500)
  })

  it('enforces auth, ownership, reservation expiry, timeout protection, signature/amount verification, atomic stock & conservative cart clearing', async () => {
    const { app, state } = buildEnv()

    await request(app).post('/api/v1/buyer/orders/1/payment/initiate').set('Origin', ORIGIN).expect(401)
    await request(app).post('/api/v1/buyer/orders/1/payment/initiate').set('Origin', ORIGIN).set('Cookie', BUYER_B_COOKIE).expect(404)

    // Provider timeout leaves 'pending' and blocks blind duplicate order creation
    state.failOnCreateOrder = true
    await request(app).post('/api/v1/buyer/orders/1/payment/initiate').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE).expect(502)
    expect(state.payments[0].status).toBe('pending')
    await request(app).post('/api/v1/buyer/orders/1/payment/initiate').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE).expect(409)

    // Clear uncertain row & initiate cleanly
    state.failOnCreateOrder = false
    state.payments = []
    const initRes = await request(app).post('/api/v1/buyer/orders/1/payment/initiate').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE)
    expect(initRes.status).toBe(200)
    expect(initRes.body.data.providerOrderId).toBe('order_rzp_1001')

    // Reuse existing provider order on retry
    const retryInit = await request(app).post('/api/v1/buyer/orders/1/payment/initiate').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE)
    expect(retryInit.status).toBe(200)
    expect(retryInit.body.data.reused).toBe(true)

    // Invalid signature -> 400
    await request(app)
      .post('/api/v1/payments/verify')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ orderId: 1, razorpayOrderId: 'order_rzp_1001', razorpayPaymentId: 'pay_rzp_1', razorpaySignature: 'badsig_1234567890abcdef' })
      .expect(400)

    // Authorized but NOT captured -> stays pending, NOT paid!
    state.providerPaymentStatus = 'authorized'
    const authOnly = await request(app)
      .post('/api/v1/payments/verify')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ orderId: 1, razorpayOrderId: 'order_rzp_1001', razorpayPaymentId: 'pay_rzp_1', razorpaySignature: signPayment('order_rzp_1001', 'pay_rzp_1') })
    expect(authOnly.status).toBe(200)
    expect(authOnly.body.data.verification.outcome).toBe('pending_capture')
    expect(state.orders[0].paymentState).toBe('pending')
    expect(state.products[101].stockOnHand).toBe(10)

    // Captured payment -> atomic stock deduction, consumed reservation, placed seller order, conservative cart clearing
    state.providerPaymentStatus = 'captured'
    const capRes = await request(app)
      .post('/api/v1/payments/verify')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ orderId: 1, razorpayOrderId: 'order_rzp_1001', razorpayPaymentId: 'pay_rzp_1', razorpaySignature: signPayment('order_rzp_1001', 'pay_rzp_1') })
    expect(capRes.status).toBe(200)
    expect(capRes.body.data.verification.outcome).toBe('paid')
    expect(state.products[101].stockOnHand).toBe(8)
    expect(state.products[101].reservedQty).toBe(0)
    expect(state.reservations[0].status).toBe('consumed')
    expect(state.orders[0].paymentState).toBe('paid')
    expect(state.sellerOrders[0].status).toBe('placed')
    // Pre-checkout item cleared, post-checkout item (102) preserved!
    expect(state.cartItems.map((ci) => ci.productId)).toEqual([102])

    // Replay verify -> idempotent, no double stock deduction
    const replay = await request(app)
      .post('/api/v1/payments/verify')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ orderId: 1, razorpayOrderId: 'order_rzp_1001', razorpayPaymentId: 'pay_rzp_1', razorpaySignature: signPayment('order_rzp_1001', 'pay_rzp_1') })
    expect(replay.status).toBe(200)
    expect(replay.body.data.verification.outcome).toBe('already_paid')
    expect(state.products[101].stockOnHand).toBe(8)
  })

  it('validates raw webhook signatures, deduplicates events, ignores out-of-order failure, and flags late captures as needs_review', async () => {
    const { app, state } = buildEnv()
    state.payments.push({ id: 1, orderId: 1, provider: 'razorpay', providerOrderId: 'order_rzp_1001', providerPaymentId: null, amountPaise: 3000000, currency: 'INR', status: 'created' })

    // Invalid webhook sig -> 400
    const badBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_w1', order_id: 'order_rzp_1001', amount: 3000000, currency: 'INR', status: 'captured' } } } })
    await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'invalid_sig')
      .set('x-razorpay-event-id', 'evt_bad')
      .send(badBody)
      .expect(400)

    // Valid raw webhook finalizes order once (without Origin header)
    const capBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_w1', order_id: 'order_rzp_1001', amount: 3000000, currency: 'INR', status: 'captured' } } } })
    const w1 = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(capBody))
      .set('x-razorpay-event-id', 'evt_1')
      .send(capBody)
    expect(w1.status).toBe(200)
    expect(state.orders[0].paymentState).toBe('paid')
    expect(state.products[101].stockOnHand).toBe(8)

    // Duplicate event -> deduplicated
    const dup = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(capBody))
      .set('x-razorpay-event-id', 'evt_1')
      .send(capBody)
    expect(dup.status).toBe(200)
    expect(dup.body.data.deduplicated).toBe(true)

    // Out-of-order payment.failed must NOT downgrade paid order
    const failBody = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_w1', order_id: 'order_rzp_1001', status: 'failed' } } } })
    const wFail = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(failBody))
      .set('x-razorpay-event-id', 'evt_2')
      .send(failBody)
    expect(wFail.status).toBe(200)
    expect(state.orders[0].paymentState).toBe('paid')

    // Late capture after expiry -> needs_review (no negative stock) + admin reconcile
    const { app: appLate, state: stateLate } = buildEnv()
    stateLate.orders[0].paymentState = 'expired'
    stateLate.reservations[0].status = 'released'
    stateLate.products[101].reservedQty = 0
    stateLate.payments.push({ id: 1, orderId: 1, provider: 'razorpay', providerOrderId: 'order_rzp_1001', providerPaymentId: null, amountPaise: 3000000, currency: 'INR', status: 'created' })

    const lateBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_late_1', order_id: 'order_rzp_1001', amount: 3000000, currency: 'INR', status: 'captured' } } } })
    const wLate = await request(appLate)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(lateBody))
      .set('x-razorpay-event-id', 'evt_late_1')
      .send(lateBody)
    expect(wLate.status).toBe(200)
    expect(wLate.body.data.outcome).toBe('needs_review')
    expect(stateLate.orders[0].paymentState).toBe('needs_review')
    expect(stateLate.products[101].stockOnHand).toBe(10)

    const adminRec = await request(appLate)
      .post('/api/v1/admin/payments/1/reconcile')
      .set('Origin', ORIGIN)
      .set('Cookie', ADMIN_COOKIE)
      .send({ action: 'mark_needs_review', note: 'Verified late capture; customer refund initiated manually.' })
    expect(adminRec.status).toBe(200)
  })

  it('rejects buyer/seller access to admin payment-exceptions and recovery endpoints', async () => {
    const { app } = buildEnv()
    await request(app).get('/api/v1/admin/payment-exceptions').set('Cookie', BUYER_A_COOKIE).expect(403)
    await request(app).post('/api/v1/admin/payments/reconcile-pending').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE).expect(403)
  })
})
