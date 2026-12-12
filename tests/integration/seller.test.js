import express from 'express'
import cookieParser from 'cookie-parser'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { requireAuth } from '../../src/middleware/auth/require-auth.js'
import { requireApprovedSeller } from '../../src/middleware/roles/require-role.js'
import { hashPassword } from '../../src/modules/auth/password.js'

const ORIGIN = 'http://127.0.0.1:5173'
const SELLER_A_COOKIE = `aminoweb_sid=${'a'.repeat(64)}`
const SELLER_B_COOKIE = `aminoweb_sid=${'b'.repeat(64)}`
const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

function createTwoSellerMockPool({ roleOverride, customQuery } = {}) {
  const sellerA = {
    sessionId: 1,
    userId: 201,
    email: 'sellera@example.com',
    fullName: 'Seller A',
    phone: null,
    role: roleOverride || 'seller',
    userStatus: 'active',
    emailVerifiedAt: null,
    sellerProfileId: 11,
    storeName: 'Alpha Solar',
    storeSlug: 'alpha-solar',
    businessName: 'Alpha Solar Pvt Ltd',
    kycStatus: 'draft',
    reviewNote: null,
  }
  const sellerB = {
    ...sellerA,
    sessionId: 2,
    userId: 202,
    email: 'sellerb@example.com',
    fullName: 'Seller B',
    sellerProfileId: 22,
    storeName: 'Beta Solar',
    storeSlug: 'beta-solar',
    businessName: 'Beta Solar Pvt Ltd',
  }

  const conn = {
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(async (sql, params) => (customQuery ? customQuery(sql, params) : [{ affectedRows: 1 }])),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
  }

  const pool = {
    getConnection: vi.fn().mockResolvedValue(conn),
    query: vi.fn(async (sql, params) => {
      if (sql.includes('FROM sessions s')) {
        const tokenHash = params?.[0]
        // Deterministic match based on session cookie token
        const isB = tokenHash && pool._lastCookie === 'B'
        return [[isB ? sellerB : sellerA]]
      }
      if (sql.includes('UPDATE sessions SET last_seen_at')) return [{ affectedRows: 1 }]
      if (sql.includes('FROM seller_profiles sp')) {
        const userId = params?.[0]
        const row = userId === 202 ? sellerB : sellerA
        return [[{
          id: row.sellerProfileId,
          userId: row.userId,
          storeName: row.storeName,
          storeSlug: row.storeSlug,
          businessName: row.businessName,
          businessType: 'private_limited',
          gstin: null,
          stateCode: 'MH',
          serviceRegion: 'Maharashtra',
          supportEmail: null,
          supportPhone: null,
          kycStatus: row.kycStatus,
          reviewNote: null,
          reviewedAt: null,
          email: row.email,
          fullName: row.fullName,
          phone: null,
        }]]
      }
      return customQuery ? customQuery(sql, params) : [[], []]
    }),
    _conn: conn,
    _lastCookie: 'A',
  }
  return pool
}

describe('seller dashboard security, two-seller isolation, and APIs', () => {
  afterEach(() => vi.clearAllMocks())

  it('rejects unauthenticated requests with 401 and buyer/admin roles with 403', async () => {
    const appNoAuth = createApp({ pool: createTwoSellerMockPool(), logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })
    await request(appNoAuth).get('/api/v1/seller/dashboard').expect(401)
    await request(appNoAuth).get('/api/v1/seller/products').expect(401)

    for (const badRole of ['buyer', 'admin']) {
      const appBadRole = createApp({
        pool: createTwoSellerMockPool({ roleOverride: badRole }),
        logger: quietLogger,
        serveFrontend: false,
        appOrigin: ORIGIN,
      })
      await request(appBadRole).get('/api/v1/seller/dashboard').set('Cookie', SELLER_A_COOKIE).expect(403)
      await request(appBadRole)
        .patch('/api/v1/seller/profile')
        .set('Origin', ORIGIN)
        .set('Cookie', SELLER_A_COOKIE)
        .send({ storeName: 'Blocked' })
        .expect(403)
    }
  })

  it('prevents sellers from modifying kycStatus, businessName, commission, or role', async () => {
    const pool = createTwoSellerMockPool()
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    for (const payload of [
      { storeName: 'Alpha', kycStatus: 'approved' },
      { storeName: 'Alpha', businessName: 'Changed Legal Name' },
      { storeName: 'Alpha', commissionBpsOverride: 100 },
      { storeName: 'Alpha', role: 'admin' },
    ]) {
      await request(app)
        .patch('/api/v1/seller/profile')
        .set('Origin', ORIGIN)
        .set('Cookie', SELLER_A_COOKIE)
        .send(payload)
        .expect(422)
    }

    const ok = await request(app)
      .patch('/api/v1/seller/profile')
      .set('Origin', ORIGIN)
      .set('Cookie', SELLER_A_COOKIE)
      .send({ storeName: 'Alpha Solar Updated', serviceRegion: 'Pune & Mumbai' })
      .expect(200)
    expect(ok.body.success).toBe(true)
  })

  it('enforces two-seller isolation across products, inventory, orders, and notifications', async () => {
    // Seller A owns product 101, seller_order 501, notification 701.
    // Seller B owns product 202, seller_order 502, notification 702.
    const pool = createTwoSellerMockPool({
      customQuery: async (sql, params) => {
        if (sql.includes('SELECT COUNT(*) AS total FROM products')) {
          return [[{ total: 1 }]]
        }
        if (sql.includes('FROM products p')) {
          const sellerId = params[0]
          return [[{
            id: sellerId === 11 ? 101 : 202,
            sku: sellerId === 11 ? 'SKU-A' : 'SKU-B',
            slug: sellerId === 11 ? 'sku-a' : 'sku-b',
            title: sellerId === 11 ? 'Seller A Panel' : 'Seller B Panel',
            pricePaise: 1500000,
            stockOnHand: 10,
            reservedQty: 2,
            status: 'approved',
            publishedAt: new Date().toISOString(),
            categoryName: 'Solar Panels',
          }]]
        }
        if (sql.includes('FROM products') && sql.includes('stock_on_hand')) {
          const sellerId = params[0]
          return [[{
            id: sellerId === 11 ? 101 : 202,
            sku: sellerId === 11 ? 'SKU-A' : 'SKU-B',
            title: sellerId === 11 ? 'Seller A Panel' : 'Seller B Panel',
            stockOnHand: 10,
            reservedQty: 2,
            status: 'approved',
          }]]
        }
        if (sql.includes('FROM seller_orders so') && sql.includes('WHERE so.id = ? AND so.seller_id = ?')) {
          const [orderId, sellerId] = params
          if (orderId === 501 && sellerId === 11) {
            return [[{
              id: 501,
              suborderNo: 'SUB-A-501',
              orderNo: 'ORD-501',
              status: 'placed',
              itemSubtotalPaise: 1500000,
              shippingTotalPaise: 0,
              createdAt: new Date().toISOString(),
              addressSnapshot: { recipientName: 'Buyer', city: 'Pune', stateCode: 'MH', pincode: '411001' },
            }]]
          }
          return [[]]
        }
        if (sql.includes('FROM order_items')) {
          return [[{ id: 1, productId: 101, titleSnapshot: 'Seller A Panel', skuSnapshot: 'SKU-A', unitPricePaise: 1500000, quantity: 1, lineTotalPaise: 1500000 }]]
        }
        if (sql.includes('FROM notifications') && sql.includes('WHERE id = ? AND user_id = ?')) {
          const [notifId, userId] = params
          if (notifId === 701 && userId === 201) {
            return [[{ id: 701, type: 'info', title: 'Seller A Alert', body: 'Hello', readAt: new Date().toISOString() }]]
          }
          return [[]]
        }
        return [{ affectedRows: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    // Seller A sees Seller A's product & order
    pool._lastCookie = 'A'
    const prodA = await request(app).get('/api/v1/seller/products').set('Cookie', SELLER_A_COOKIE).expect(200)
    expect(prodA.body.data.items[0].title).toBe('Seller A Panel')
    await request(app).get('/api/v1/seller/orders/501').set('Cookie', SELLER_A_COOKIE).expect(200)

    // Seller B sees only Seller B's product & inventory, and gets 404 for Seller A's order 501 & notification 701
    pool._lastCookie = 'B'
    const prodB = await request(app).get('/api/v1/seller/products').set('Cookie', SELLER_B_COOKIE).expect(200)
    expect(prodB.body.data.items[0].title).toBe('Seller B Panel')

    const invB = await request(app).get('/api/v1/seller/inventory').set('Cookie', SELLER_B_COOKIE).expect(200)
    expect(invB.body.data.items[0].sku).toBe('SKU-B')
    expect(invB.body.data.items[0].availableQty).toBe(8)

    await request(app).get('/api/v1/seller/orders/501').set('Cookie', SELLER_B_COOKIE).expect(404)
    await request(app).patch('/api/v1/seller/notifications/701/read').set('Origin', ORIGIN).set('Cookie', SELLER_B_COOKIE).expect(404)
  })

  it('blocks unapproved sellers from restricted operations via requireApprovedSeller', async () => {
    const pool = createTwoSellerMockPool()
    const guardApp = express()
    guardApp.use(cookieParser())
    guardApp.post('/restricted-publish', requireAuth(pool), requireApprovedSeller, (_req, res) => res.json({ ok: true }))

    const res = await request(guardApp).post('/restricted-publish').set('Cookie', SELLER_A_COOKIE).expect(403)
    expect(res.body.error.code).toBe('seller_not_approved')
  })

  it('verifies password change and revokes seller sessions atomically', async () => {
    const currentHash = await hashPassword('OldSeller#2026')
    const queries = []
    const pool = createTwoSellerMockPool({
      customQuery: async (sql) => {
        queries.push(sql)
        if (sql.includes('SELECT id, password_hash')) return [[{ id: 201, passwordHash: currentHash }]]
        return [{ affectedRows: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    await request(app)
      .post('/api/v1/seller/security/change-password')
      .set('Origin', ORIGIN)
      .set('Cookie', SELLER_A_COOKIE)
      .send({ currentPassword: 'Wrong#Password1', newPassword: 'NewSeller#2026' })
      .expect(401)

    const ok = await request(app)
      .post('/api/v1/seller/security/change-password')
      .set('Origin', ORIGIN)
      .set('Cookie', SELLER_A_COOKIE)
      .send({ currentPassword: 'OldSeller#2026', newPassword: 'NewSeller#2026' })
      .expect(200)

    expect(ok.headers['set-cookie']?.[0]).toContain('aminoweb_sid=;')
    expect(queries.some((q) => q.includes('UPDATE sessions SET revoked_at'))).toBe(true)
    expect(pool._conn.commit).toHaveBeenCalledTimes(1)
  })
})
