import crypto from 'node:crypto'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'

const ORIGIN = 'http://127.0.0.1:5173'
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }
const BUYER_A_COOKIE = `aminoweb_sid=${'a'.repeat(64)}`
const BUYER_B_COOKIE = `aminoweb_sid=${'b'.repeat(64)}`
const SELLER_A_COOKIE = `aminoweb_sid=${'c'.repeat(64)}`
const SELLER_B_COOKIE = `aminoweb_sid=${'d'.repeat(64)}`

function sha(tok) {
  return crypto.createHash('sha256').update(tok).digest('hex')
}

function buildEnv() {
  const state = {
    users: {
      1: { id: 1, email: 'buyera@example.com', fullName: 'Buyer A', role: 'buyer', status: 'active' },
      2: { id: 2, email: 'buyerb@example.com', fullName: 'Buyer B', role: 'buyer', status: 'active' },
      3: { id: 3, email: 'sellera@example.com', fullName: 'Seller A', role: 'seller', status: 'active' },
      4: { id: 4, email: 'sellerb@example.com', fullName: 'Seller B', role: 'seller', status: 'active' },
    },
    sellers: {
      11: { id: 11, userId: 3, storeName: 'SunVolt', stateCode: 'MH', kycStatus: 'approved', commissionOverrideBps: null },
      12: { id: 12, userId: 4, storeName: 'GreenGrid', stateCode: 'KA', kycStatus: 'approved', commissionOverrideBps: 1000 },
    },
    categories: {
      1: { id: 1, name: 'Solar Panels', active: true },
      2: { id: 2, name: 'Inverters', active: true },
    },
    sellerCategories: [
      { sellerId: 11, categoryId: 1, status: 'approved' },
      { sellerId: 11, categoryId: 2, status: 'approved' },
      { sellerId: 12, categoryId: 2, status: 'approved' },
    ],
    products: {
      101: { id: 101, sellerId: 11, categoryId: 1, brandId: null, sku: 'SP-550', slug: 'sp-550', title: 'Solar 550W', pricePaise: 1500000, stockOnHand: 5, reservedQty: 0, status: 'approved', publishedAt: new Date() },
      102: { id: 102, sellerId: 11, categoryId: 2, brandId: null, sku: 'INV-5K', slug: 'inv-5k', title: 'Inverter 5kW', pricePaise: 2500000, stockOnHand: 4, reservedQty: 0, status: 'approved', publishedAt: new Date() },
      103: { id: 103, sellerId: 12, categoryId: 2, brandId: null, sku: 'GG-3K', slug: 'gg-3k', title: 'GreenGrid 3kW', pricePaise: 1000000, stockOnHand: 3, reservedQty: 0, status: 'approved', publishedAt: new Date() },
    },
    addresses: {
      201: { id: 201, buyerId: 1, label: 'Home', recipientName: 'Buyer A', phone: '9876543210', line1: '12 Solar St', line2: null, city: 'Pune', stateCode: 'MH', pincode: '411001', isDefault: true },
      202: { id: 202, buyerId: 2, label: 'Office', recipientName: 'Buyer B', phone: '9876543211', line1: '34 Wind Rd', line2: null, city: 'Bengaluru', stateCode: 'KA', pincode: '560001', isDefault: true },
    },
    carts: {
      1: { id: 1, buyerId: 1 },
      2: { id: 2, buyerId: 2 },
    },
    cartItems: [
      { id: 1, cartId: 1, productId: 101, quantity: 2 },
      { id: 2, cartId: 1, productId: 102, quantity: 1 },
      { id: 3, cartId: 1, productId: 103, quantity: 1 },
    ],
    orders: [],
    sellerOrders: [],
    orderItems: [],
    reservations: [],
    payments: [],
    notifications: [],
    auditLogs: [],
    nextOrderId: 1,
    nextSellerOrderId: 1,
    nextOrderItemId: 1,
    nextResId: 1,
    defaultCommissionBps: 800,
    failOnReserveProductId: null,
  }

  let txLock = Promise.resolve()
  let snapshot = null

  async function runSql(sql, params = []) {
    const n = sql.replace(/\s+/g, ' ').trim()

    if (n.includes('FROM sessions s INNER JOIN users u ON u.id = s.user_id')) {
      const map = { [sha('a'.repeat(64))]: state.users[1], [sha('b'.repeat(64))]: state.users[2], [sha('c'.repeat(64))]: state.users[3], [sha('d'.repeat(64))]: state.users[4] }
      const u = map[params[0]]
      if (!u) return [[]]
      const sp = Object.values(state.sellers).find((s) => s.userId === u.id) || null
      return [[{
        sessionId: `s-${u.id}`,
        expiresAt: new Date(Date.now() + 3600_000),
        userId: u.id,
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        userStatus: u.status,
        sellerProfileId: sp?.id ?? null,
        storeName: sp?.storeName ?? null,
        kycStatus: sp?.kycStatus ?? null,
      }]]
    }
    if (n.startsWith('UPDATE sessions SET last_seen_at')) return [{ affectedRows: 1 }]

    if (n.startsWith('SELECT id, email, full_name AS fullName, role, status FROM users WHERE id = ?')) {
      const u = state.users[Number(params[0])]
      return [u ? [u] : []]
    }

    if (n.includes('FROM addresses') && n.includes('WHERE id = ? AND buyer_id = ?')) {
      const a = state.addresses[Number(params[0])]
      return [a && a.buyerId === Number(params[1]) ? [a] : []]
    }

    if (n.startsWith('SELECT id, buyer_id AS buyerId FROM carts WHERE buyer_id = ?')) {
      const c = state.carts[Number(params[0])]
      return [c ? [c] : []]
    }
    if (n.startsWith('SELECT id, cart_id AS cartId, product_id AS productId, quantity FROM cart_items')) {
      return [state.cartItems.filter((ci) => ci.cartId === Number(params[0])).sort((a, b) => a.productId - b.productId)]
    }

    if (n.includes('FROM products p INNER JOIN seller_profiles sp')) {
      const ids = params.map(Number)
      const rows = ids
        .map((id) => state.products[id])
        .filter(Boolean)
        .map((p) => {
          const sp = state.sellers[p.sellerId]
          const u = state.users[sp.userId]
          const c = state.categories[p.categoryId]
          const sc = state.sellerCategories.find((x) => x.sellerId === p.sellerId && x.categoryId === p.categoryId && x.status === 'approved')
          return {
            ...p,
            storeName: sp.storeName,
            sellerStateCode: sp.stateCode,
            sellerKycStatus: sp.kycStatus,
            commissionOverrideBps: sp.commissionOverrideBps,
            sellerUserStatus: u.status,
            categoryName: c.name,
            categoryActive: c.active,
            brandName: null,
            brandActive: true,
            sellerCategoryApproved: Boolean(sc),
          }
        })
      return [rows]
    }

    if (n.startsWith('SELECT setting_value AS settingValue FROM settings')) {
      return [[{ settingValue: JSON.stringify({ value: state.defaultCommissionBps }) }]]
    }

    if (n.includes('FROM orders WHERE buyer_id = ? AND idempotency_key = ?')) {
      const o = state.orders.find((x) => x.buyerId === Number(params[0]) && x.idempotencyKey === params[1])
      return [o ? [o] : []]
    }
    if (n.includes('FROM orders o WHERE o.buyer_id = ? AND o.payment_state = \'created\'')) {
      const o = state.orders.find((x) => x.buyerId === Number(params[0]) && x.paymentState === 'created' && state.reservations.some((r) => r.orderId === x.id && r.status === 'active' && r.expiresAt > new Date()))
      return [o ? [o] : []]
    }

    if (n.includes('FROM inventory_reservations WHERE product_id IN')) {
      const ids = params.map(Number)
      return [state.reservations.filter((r) => ids.includes(r.productId) && r.status === 'active' && r.expiresAt <= new Date())]
    }
    if (n.startsWith('SELECT id, payment_state AS paymentState FROM orders WHERE id = ?')) {
      const o = state.orders.find((x) => x.id === Number(params[0]))
      return [o ? [o] : []]
    }
    if (n.startsWith('SELECT id, status FROM payments WHERE order_id = ?')) {
      return [state.payments.filter((p) => p.orderId === Number(params[0]))]
    }
    if (n.startsWith('SELECT id, product_id AS productId, quantity FROM inventory_reservations WHERE order_id = ? AND status = \'active\'')) {
      return [state.reservations.filter((r) => r.orderId === Number(params[0]) && r.status === 'active')]
    }
    if (n.startsWith('SELECT id FROM products WHERE id IN')) return [[]]

    if (n.startsWith('UPDATE inventory_reservations SET status = \'released\'')) {
      let count = 0
      for (const r of state.reservations) {
        if (r.orderId === Number(params[0]) && r.status === 'active') {
          r.status = 'released'
          r.releasedAt = new Date()
          count += 1
        }
      }
      return [{ affectedRows: count }]
    }
    if (n.startsWith('UPDATE products SET reserved_qty = reserved_qty - ?')) {
      const [qty, pid] = params
      const p = state.products[Number(pid)]
      if (p && p.reservedQty >= Number(qty)) {
        p.reservedQty -= Number(qty)
        return [{ affectedRows: 1 }]
      }
      return [{ affectedRows: 0 }]
    }
    if (n.startsWith('UPDATE orders SET payment_state = \'expired\'')) {
      const o = state.orders.find((x) => x.id === Number(params[0]))
      if (o) o.paymentState = 'expired'
      return [{ affectedRows: o ? 1 : 0 }]
    }
    if (n.startsWith('UPDATE seller_orders SET status = \'cancelled\'')) {
      for (const so of state.sellerOrders) {
        if (so.orderId === Number(params[0]) && so.status === 'awaiting_payment') so.status = 'cancelled'
      }
      return [{ affectedRows: 1 }]
    }

    if (n.startsWith('INSERT INTO orders (')) {
      const id = state.nextOrderId++
      state.orders.push({
        id,
        orderNo: params[0],
        buyerId: Number(params[1]),
        idempotencyKey: params[2],
        addressSnapshot: JSON.parse(params[3]),
        currency: 'INR',
        itemSubtotalPaise: Number(params[4]),
        shippingTotalPaise: Number(params[5]),
        taxInclusive: true,
        grandTotalPaise: Number(params[6]),
        paymentState: 'created',
        createdAt: new Date(),
      })
      return [{ insertId: id, affectedRows: 1 }]
    }
    if (n.startsWith('INSERT INTO seller_orders (')) {
      const id = state.nextSellerOrderId++
      state.sellerOrders.push({
        id,
        orderId: Number(params[0]),
        sellerId: Number(params[1]),
        suborderNo: params[2],
        status: 'awaiting_payment',
        itemSubtotalPaise: Number(params[3]),
        shippingTotalPaise: Number(params[4]),
        commissionBps: Number(params[5]),
        commissionPaise: Number(params[6]),
        sellerEarningPaise: Number(params[7]),
      })
      return [{ insertId: id, affectedRows: 1 }]
    }
    if (n.startsWith('INSERT INTO order_items (')) {
      const id = state.nextOrderItemId++
      state.orderItems.push({
        id,
        sellerOrderId: Number(params[0]),
        productId: Number(params[1]),
        titleSnapshot: params[2],
        skuSnapshot: params[3],
        unitPricePaise: Number(params[4]),
        quantity: Number(params[5]),
        lineTotalPaise: Number(params[6]),
      })
      return [{ insertId: id, affectedRows: 1 }]
    }
    if (n.startsWith('UPDATE products SET reserved_qty = reserved_qty + ?')) {
      const [qty, pid] = params
      if (state.failOnReserveProductId && Number(pid) === state.failOnReserveProductId) {
        return [{ affectedRows: 0 }]
      }
      const p = state.products[Number(pid)]
      if (!p || p.stockOnHand - p.reservedQty < Number(qty)) return [{ affectedRows: 0 }]
      p.reservedQty += Number(qty)
      return [{ affectedRows: 1 }]
    }
    if (n.startsWith('INSERT INTO inventory_reservations')) {
      const id = state.nextResId++
      state.reservations.push({
        id,
        orderId: Number(params[0]),
        productId: Number(params[1]),
        quantity: Number(params[2]),
        status: 'active',
        expiresAt: new Date(Date.now() + Number(params[3]) * 60_000),
        releasedAt: null,
      })
      return [{ insertId: id, affectedRows: 1 }]
    }

    if (n.includes('FROM orders WHERE id = ? AND buyer_id = ?')) {
      const o = state.orders.find((x) => x.id === Number(params[0]) && x.buyerId === Number(params[1]))
      return [o ? [o] : []]
    }
    if (n.includes('FROM seller_orders so INNER JOIN seller_profiles sp')) {
      return [state.sellerOrders
        .filter((so) => so.orderId === Number(params[0]))
        .map((so) => ({ ...so, storeName: state.sellers[so.sellerId].storeName }))]
    }
    if (n.includes('FROM order_items WHERE seller_order_id IN')) {
      const ids = params.map(Number)
      return [state.orderItems.filter((oi) => ids.includes(oi.sellerOrderId))]
    }
    if (n.includes('FROM inventory_reservations WHERE order_id = ? ORDER BY id ASC')) {
      return [state.reservations.filter((r) => r.orderId === Number(params[0]))]
    }

    if (n.includes('FROM seller_profiles sp INNER JOIN users u ON u.id = sp.user_id WHERE sp.user_id = ?')) {
      const sp = Object.values(state.sellers).find((s) => s.userId === Number(params[0]))
      return [sp ? [{ ...sp, userStatus: state.users[sp.userId].status }] : []]
    }
    if (n.includes('FROM seller_orders so INNER JOIN orders o ON o.id = so.order_id') && n.includes('WHERE so.id = ? AND so.seller_id = ?')) {
      const so = state.sellerOrders.find((x) => x.id === Number(params[0]) && x.sellerId === Number(params[1]))
      if (!so) return [[]]
      const o = state.orders.find((x) => x.id === so.orderId)
      return [[{ ...so, orderNo: o.orderNo, createdAt: o.createdAt, addressSnapshot: o.addressSnapshot }]]
    }
    if (n.includes('FROM order_items WHERE seller_order_id = ?')) {
      return [state.orderItems.filter((oi) => oi.sellerOrderId === Number(params[0]))]
    }

    if (n.startsWith('INSERT INTO notifications')) {
      state.notifications.push(params)
      return [{ insertId: state.notifications.length }]
    }
    if (n.startsWith('INSERT INTO audit_logs')) {
      state.auditLogs.push(params)
      return [{ insertId: state.auditLogs.length }]
    }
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
        beginTransaction: vi.fn(async () => {
          snapshot = JSON.stringify(state)
        }),
        query: vi.fn((sql, params) => runSql(sql, params)),
        execute: vi.fn((sql, params) => runSql(sql, params)),
        commit: vi.fn(async () => { snapshot = null }),
        rollback: vi.fn(async () => {
          if (snapshot) {
            const restored = JSON.parse(snapshot)
            Object.assign(state, restored)
            for (const r of state.reservations) r.expiresAt = new Date(r.expiresAt)
            for (const o of state.orders) o.createdAt = new Date(o.createdAt)
            for (const p of Object.values(state.products)) p.publishedAt = p.publishedAt ? new Date(p.publishedAt) : null
            snapshot = null
          }
        }),
        release: vi.fn(() => release()),
      }
    }),
  }

  const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })
  return { app, state }
}

describe('Phase 11A.2 checkout, inventory reservations, and multi-seller order splitting', () => {
  it('enforces auth, role, empty cart, cross-buyer address, eligibility, preview staleness, and tampering rejection', async () => {
    const { app, state } = buildEnv()

    await request(app).post('/api/v1/checkout/preview').set('Origin', ORIGIN).send({ addressId: 201 }).expect(401)
    await request(app).post('/api/v1/checkout/preview').set('Origin', ORIGIN).set('Cookie', SELLER_A_COOKIE).send({ addressId: 201 }).expect(403)
    await request(app).post('/api/v1/checkout/preview').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE).send({ addressId: 202 }).expect(404)

    // Client tampering rejected by strict schema
    await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 201, idempotencyKey: 'idem-key-12345', previewToken: 'a'.repeat(32), pricePaise: 1 })
      .expect(422)

    // Preview succeeds
    const prev = await request(app)
      .post('/api/v1/checkout/preview')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 201 })
    expect(prev.status).toBe(200)
    expect(prev.body.data.valid).toBe(true)
    expect(prev.body.data.summary.grandTotalPaise).toBe(6500000)
    const token = prev.body.data.previewToken

    // Price change after preview -> 409 preview_stale
    state.products[101].pricePaise = 1600000
    const stale = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 201, idempotencyKey: 'idem-key-12345', previewToken: token })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('preview_stale')

    // Seller category revoked -> 422 checkout_ineligible
    state.sellerCategories = state.sellerCategories.filter((x) => !(x.sellerId === 11 && x.categoryId === 1))
    const revoked = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 201, idempotencyKey: 'idem-key-12345', previewToken: token })
    expect(revoked.status).toBe(422)

    // Empty cart -> 422
    await request(app)
      .post('/api/v1/checkout/preview')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_B_COOKIE)
      .send({ addressId: 202 })
      .expect(422)
  })

  it('splits multi-seller order, snapshots prices/address/commission, preserves cart, supports idempotency, rollback, expiry & ownership', async () => {
    const { app, state } = buildEnv()

    const prev = await request(app)
      .post('/api/v1/checkout/preview')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 201 })
    expect(prev.status).toBe(200)
    const token = prev.body.data.previewToken

    // Simulate partial reservation failure -> full rollback
    state.failOnReserveProductId = 102
    const failedTx = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 201, idempotencyKey: 'idem-rollback-1', previewToken: token })
    expect(failedTx.status).toBe(409)
    expect(state.orders).toHaveLength(0)
    expect(state.reservations).toHaveLength(0)
    expect(state.products[101].reservedQty).toBe(0)
    state.failOnReserveProductId = null

    // Successful multi-seller checkout
    const ok = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 201, idempotencyKey: 'idem-order-1001', previewToken: token })
    expect(ok.status).toBe(201)
    const order = ok.body.data.order
    expect(order.paymentState).toBe('created')
    expect(order.grandTotalPaise).toBe(6500000)
    expect(order.sellerOrders).toHaveLength(2)
    expect(state.orderItems).toHaveLength(3)
    expect(state.reservations).toHaveLength(3)
    expect(state.products[101].stockOnHand).toBe(5)
    expect(state.products[101].reservedQty).toBe(2)
    expect(state.cartItems).toHaveLength(3) // cart preserved before payment

    // Commission snapshots: Seller 11 (8% of 5,500,000 = 440,000), Seller 12 (10% of 1,000,000 = 100,000)
    expect(state.sellerOrders[0].commissionPaise).toBe(440000)
    expect(state.sellerOrders[1].commissionPaise).toBe(100000)

    // Idempotent retry returns same order without new reservations
    const retry = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 201, idempotencyKey: 'idem-order-1001', previewToken: token })
    expect(retry.status).toBe(200)
    expect(retry.body.data.idempotentReplay).toBe(true)
    expect(state.orders).toHaveLength(1)

    // Conflicting idempotency key reuse -> 409
    await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .send({ addressId: 999, idempotencyKey: 'idem-order-1001', previewToken: token })
      .expect(409)

    // Cross-buyer order & cross-seller suborder isolation -> 404
    await request(app).get(`/api/v1/buyer/orders/${order.id}`).set('Cookie', BUYER_B_COOKIE).expect(404)
    await request(app).get(`/api/v1/seller/orders/${order.sellerOrders[0].id}`).set('Cookie', SELLER_B_COOKIE).expect(404)

    // Cancel unpaid order releases stock once; repeated cancel returns 409
    const cancel1 = await request(app)
      .post(`/api/v1/buyer/orders/${order.id}/cancel`)
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
    expect(cancel1.status).toBe(200)
    expect(state.products[101].reservedQty).toBe(0)
    await request(app)
      .post(`/api/v1/buyer/orders/${order.id}/cancel`)
      .set('Origin', ORIGIN)
      .set('Cookie', BUYER_A_COOKIE)
      .expect(409)
  })

  it('prevents overselling under concurrent checkout and protects ambiguous payment holds on lazy expiry', async () => {
    const { app, state } = buildEnv()
    // Limit product 101 stock to 2 units, Buyer A & Buyer B both want 2 units
    state.products[101].stockOnHand = 2
    state.cartItems = [
      { id: 1, cartId: 1, productId: 101, quantity: 2 },
      { id: 2, cartId: 2, productId: 101, quantity: 2 },
    ]

    const prevA = await request(app).post('/api/v1/checkout/preview').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE).send({ addressId: 201 })
    const prevB = await request(app).post('/api/v1/checkout/preview').set('Origin', ORIGIN).set('Cookie', BUYER_B_COOKIE).send({ addressId: 202 })

    const [resA, resB] = await Promise.all([
      request(app).post('/api/v1/checkout').set('Origin', ORIGIN).set('Cookie', BUYER_A_COOKIE).send({ addressId: 201, idempotencyKey: 'race-a-1001', previewToken: prevA.body.data.previewToken }),
      request(app).post('/api/v1/checkout').set('Origin', ORIGIN).set('Cookie', BUYER_B_COOKIE).send({ addressId: 202, idempotencyKey: 'race-b-1001', previewToken: prevB.body.data.previewToken }),
    ])
    expect([resA.status, resB.status].sort()).toEqual([201, 422])
    expect(state.products[101].reservedQty).toBe(2)

    // Simulate expired hold WITH an ambiguous 'pending' payment -> must NOT be released
    const winnerOrder = resA.status === 201 ? resA.body.data.order : resB.body.data.order
    state.reservations[0].expiresAt = new Date(Date.now() - 60_000)
    state.payments.push({ id: 1, orderId: winnerOrder.id, status: 'pending' })

    const loserRetry = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', ORIGIN)
      .set('Cookie', resA.status === 201 ? BUYER_B_COOKIE : BUYER_A_COOKIE)
      .send({
        addressId: resA.status === 201 ? 202 : 201,
        idempotencyKey: 'race-loser-retry',
        previewToken: (resA.status === 201 ? prevB : prevA).body.data.previewToken,
      })
    expect(loserRetry.status).toBe(422)
    expect(state.products[101].reservedQty).toBe(2)
  })
})
