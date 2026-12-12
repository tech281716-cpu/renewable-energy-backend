import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'

const ORIGIN = 'http://127.0.0.1:5173'
const COOKIE_BUYER_A = `aminoweb_sid=${'a'.repeat(64)}`
const COOKIE_BUYER_B = `aminoweb_sid=${'b'.repeat(64)}`
const COOKIE_SELLER = `aminoweb_sid=${'c'.repeat(64)}`
const COOKIE_ADMIN = `aminoweb_sid=${'d'.repeat(64)}`
const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

describe('Phase 11A.1 multi-seller shopping cart API', () => {
  afterEach(() => vi.clearAllMocks())

  function buildStatefulCartEnv() {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const state = {
      users: {
        1: { id: 1, email: 'buyera@example.com', fullName: 'Buyer A', role: 'buyer', status: 'active' },
        2: { id: 2, email: 'buyerb@example.com', fullName: 'Buyer B', role: 'buyer', status: 'active' },
        3: { id: 3, email: 'seller@example.com', fullName: 'Seller A', role: 'seller', status: 'active' },
        4: { id: 4, email: 'seller2@example.com', fullName: 'Seller B', role: 'seller', status: 'active' },
        9: { id: 9, email: 'admin@aminoweb.local', fullName: 'Admin', role: 'admin', status: 'active' },
      },
      sellers: {
        11: { id: 11, userId: 3, storeName: 'Alpha Solar', stateCode: 'MH', kycStatus: 'approved' },
        22: { id: 22, userId: 4, storeName: 'Beta Energy', stateCode: 'KA', kycStatus: 'approved' },
      },
      categories: {
        1: { id: 1, name: 'Solar Panels', active: true },
        2: { id: 2, name: 'Inactive Cat', active: false },
      },
      brands: {
        1: { id: 1, name: 'SunPeak', active: true },
      },
      products: {
        101: { id: 101, sellerId: 11, categoryId: 1, brandId: 1, slug: 'alpha-550w', title: 'Alpha 550W Panel', pricePaise: 1450000, stockOnHand: 5, reservedQty: 1, status: 'approved', publishedAt: now },
        102: { id: 102, sellerId: 22, categoryId: 1, brandId: 1, slug: 'beta-400w', title: 'Beta 400W Panel', pricePaise: 1000000, stockOnHand: 8, reservedQty: 0, status: 'approved', publishedAt: now },
        103: { id: 103, sellerId: 11, categoryId: 1, brandId: 1, slug: 'draft-panel', title: 'Draft Panel', pricePaise: 500000, stockOnHand: 5, reservedQty: 0, status: 'draft', publishedAt: null },
        104: { id: 104, sellerId: 11, categoryId: 1, brandId: 1, slug: 'oos-panel', title: 'OOS Panel', pricePaise: 500000, stockOnHand: 2, reservedQty: 2, status: 'approved', publishedAt: now },
        105: { id: 105, sellerId: 11, categoryId: 2, brandId: 1, slug: 'inactive-cat-panel', title: 'Inactive Cat', pricePaise: 500000, stockOnHand: 5, reservedQty: 0, status: 'approved', publishedAt: now },
      },
      images: [{ id: 501, productId: 101, altText: 'Alpha', sortOrder: 0 }],
      carts: [],
      cartItems: [],
      nextCartId: 1,
      nextItemId: 1,
    }

    let snapshot = null
    // Simple async mutex to mirror MySQL FOR UPDATE row locking on concurrent requests
    let txLock = Promise.resolve()

    async function runSql(sql, params = []) {
      const n = sql.replace(/\s+/g, ' ').trim()

      if (n.includes('FROM sessions s INNER JOIN users u ON u.id = s.user_id')) {
        const cryptoMod = await import('node:crypto')
        const map = { a: state.users[1], b: state.users[2], c: state.users[3], d: state.users[9] }
        for (const [ch, u] of Object.entries(map)) {
          const h = cryptoMod.createHash('sha256').update(ch.repeat(64)).digest('hex')
          if (h === params[0]) {
            return [[{
              sessionId: `s-${u.id}`,
              expiresAt: new Date(Date.now() + 3600_000),
              userId: u.id,
              email: u.email,
              fullName: u.fullName,
              role: u.role,
              userStatus: u.status,
              sellerProfileId: null,
            }]]
          }
        }
        return [[]]
      }
      if (n.startsWith('UPDATE sessions SET last_seen_at')) return [{ affectedRows: 1 }]

      if (n.startsWith('INSERT INTO carts (buyer_id)')) {
        const buyerId = Number(params[0])
        let cart = state.carts.find((c) => c.buyerId === buyerId)
        if (!cart) {
          cart = { id: state.nextCartId++, buyerId }
          state.carts.push(cart)
        }
        return [{ insertId: cart.id, affectedRows: 1 }]
      }

      if (n.startsWith('SELECT id FROM carts WHERE buyer_id = ?')) {
        const cart = state.carts.find((c) => c.buyerId === Number(params[0]))
        return [cart ? [cart] : []]
      }

      if (n.includes('FROM products p') && n.includes('WHERE p.id = ?')) {
        const p = state.products[Number(params[0])]
        if (!p) return [[]]
        const c = state.categories[p.categoryId]
        const b = p.brandId ? state.brands[p.brandId] : null
        const s = state.sellers[p.sellerId]
        const u = state.users[s.userId]
        return [[{
          ...p,
          categoryActive: c.active,
          brandActive: b ? b.active : true,
          storeName: s.storeName,
          sellerKycStatus: s.kycStatus,
          sellerUserStatus: u.status,
          sellerCategoryApproved: true,
        }]]
      }

      if (n.startsWith('SELECT id, quantity FROM cart_items WHERE cart_id = ? AND product_id = ?')) {
        const [cartId, productId] = params
        const item = state.cartItems.find((i) => i.cartId === Number(cartId) && i.productId === Number(productId))
        return [item ? [item] : []]
      }

      if (n.startsWith('SELECT COUNT(*) AS total FROM cart_items WHERE cart_id = ?')) {
        return [[{ total: state.cartItems.filter((i) => i.cartId === Number(params[0])).length }]]
      }

      if (n.startsWith('INSERT INTO cart_items (cart_id, product_id, quantity)')) {
        const [cartId, productId, quantity] = params
        const dup = state.cartItems.find((i) => i.cartId === Number(cartId) && i.productId === Number(productId))
        if (dup) throw new Error('Duplicate cart_items row')
        const item = { id: state.nextItemId++, cartId: Number(cartId), productId: Number(productId), quantity: Number(quantity), updatedAt: new Date() }
        state.cartItems.push(item)
        return [{ insertId: item.id, affectedRows: 1 }]
      }

      if (n.startsWith('UPDATE cart_items SET quantity = ? WHERE id = ?')) {
        const [quantity, id] = params
        const item = state.cartItems.find((i) => i.id === Number(id))
        if (item) item.quantity = Number(quantity)
        return [{ affectedRows: item ? 1 : 0 }]
      }

      if (n.startsWith('SELECT ci.id') && n.includes('FROM cart_items ci INNER JOIN carts c ON c.id = ci.cart_id WHERE ci.id = ? AND c.buyer_id = ?')) {
        const [itemId, buyerId] = params
        const cart = state.carts.find((c) => c.buyerId === Number(buyerId))
        const item = cart ? state.cartItems.find((i) => i.id === Number(itemId) && i.cartId === cart.id) : null
        return [item ? [item] : []]
      }

      if (n.startsWith('DELETE ci FROM cart_items ci INNER JOIN carts c ON c.id = ci.cart_id WHERE ci.id = ? AND c.buyer_id = ?')) {
        const [itemId, buyerId] = params
        const cart = state.carts.find((c) => c.buyerId === Number(buyerId))
        const before = state.cartItems.length
        if (cart) {
          state.cartItems = state.cartItems.filter((i) => !(i.id === Number(itemId) && i.cartId === cart.id))
        }
        return [{ affectedRows: before - state.cartItems.length }]
      }

      if (n.startsWith('DELETE ci FROM cart_items ci INNER JOIN carts c ON c.id = ci.cart_id WHERE c.buyer_id = ?')) {
        const cart = state.carts.find((c) => c.buyerId === Number(params[0]))
        if (cart) {
          state.cartItems = state.cartItems.filter((i) => i.cartId !== cart.id)
        }
        return [{ affectedRows: 1 }]
      }

      if (n.includes('FROM cart_items ci INNER JOIN products p')) {
        const cartId = Number(params[0])
        return [state.cartItems
          .filter((i) => i.cartId === cartId)
          .map((i) => {
            const p = state.products[i.productId]
            const c = state.categories[p.categoryId]
            const b = p.brandId ? state.brands[p.brandId] : null
            const s = state.sellers[p.sellerId]
            const u = state.users[s.userId]
            return {
              itemId: i.id,
              productId: p.id,
              quantity: i.quantity,
              updatedAt: i.updatedAt,
              sellerId: p.sellerId,
              slug: p.slug,
              title: p.title,
              pricePaise: p.pricePaise,
              stockOnHand: p.stockOnHand,
              reservedQty: p.reservedQty,
              status: p.status,
              publishedAt: p.publishedAt,
              brandId: p.brandId,
              categoryName: c.name,
              categoryActive: c.active,
              brandName: b?.name || null,
              brandActive: b ? b.active : true,
              storeName: s.storeName,
              sellerStateCode: s.stateCode,
              sellerKycStatus: s.kycStatus,
              sellerUserStatus: u.status,
              sellerCategoryApproved: true,
            }
          })]
      }

      if (n.includes('FROM product_images WHERE product_id IN (?)')) {
        return [state.images.filter((img) => params[0].includes(img.productId))]
      }

      return [[]]
    }

    const pool = {
      query: vi.fn((sql, params) => runSql(sql, params)),
      execute: vi.fn((sql, params) => runSql(sql, params)),
      getConnection: vi.fn(async () => {
        let releaseLock
        const prev = txLock
        txLock = new Promise((res) => { releaseLock = res })
        await prev
        return {
          beginTransaction: vi.fn(async () => {
            snapshot = structuredClone({ carts: state.carts, cartItems: state.cartItems })
          }),
          query: vi.fn((sql, params) => runSql(sql, params)),
          execute: vi.fn((sql, params) => runSql(sql, params)),
          commit: vi.fn(async () => { snapshot = null }),
          rollback: vi.fn(async () => {
            if (snapshot) {
              state.carts = snapshot.carts
              state.cartItems = snapshot.cartItems
              snapshot = null
            }
          }),
          release: vi.fn(() => releaseLock()),
        }
      }),
    }

    return { app: createApp({ pool, logger: quietLogger }), state }
  }

  it('enforces buyer-only auth, ownership isolation, and rejects client-supplied tampering fields', async () => {
    const { app } = buildStatefulCartEnv()

    expect((await request(app).get('/api/v1/cart')).status).toBe(401)
    expect((await request(app).get('/api/v1/cart').set('Cookie', COOKIE_SELLER)).status).toBe(403)
    expect((await request(app).get('/api/v1/cart').set('Cookie', COOKIE_ADMIN)).status).toBe(403)

    const tampered = await request(app)
      .post('/api/v1/cart/items')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_A)
      .send({ productId: 101, quantity: 1, buyerId: 2, pricePaise: 1 })
    expect(tampered.status).toBe(422)

    const added = await request(app)
      .post('/api/v1/cart/items')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_A)
      .send({ productId: 101, quantity: 1 })
    expect(added.status).toBe(201)
    const itemId = added.body.data.sellerGroups[0].items[0].id

    const buyerBUpdate = await request(app)
      .patch(`/api/v1/cart/items/${itemId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_B)
      .send({ quantity: 2 })
    expect(buyerBUpdate.status).toBe(404)

    const buyerBDelete = await request(app)
      .delete(`/api/v1/cart/items/${itemId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_B)
    expect(buyerBDelete.status).toBe(404)
  })

  it('validates quantities, stock bounds, and product eligibility before adding to cart', async () => {
    const { app, state } = buildStatefulCartEnv()

    for (const badQty of [0, -1, 1.5, 101]) {
      const r = await request(app)
        .post('/api/v1/cart/items')
        .set('Origin', ORIGIN)
        .set('Cookie', COOKIE_BUYER_A)
        .send({ productId: 101, quantity: badQty })
      expect(r.status).toBe(422)
    }

    // Available stock on 101 is 5 - 1 = 4
    const overStock = await request(app)
      .post('/api/v1/cart/items')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_A)
      .send({ productId: 101, quantity: 5 })
    expect(overStock.status).toBe(409)

    // Draft, OOS, inactive category rejected
    expect((await request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER_A).send({ productId: 103, quantity: 1 })).status).toBe(422)
    expect((await request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER_A).send({ productId: 104, quantity: 1 })).status).toBe(409)
    expect((await request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER_A).send({ productId: 105, quantity: 1 })).status).toBe(422)

    // Suspended seller rejected
    state.users[3].status = 'suspended'
    expect((await request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER_A).send({ productId: 101, quantity: 1 })).status).toBe(422)
  })

  it('groups multi-seller items, computes exact integer-paise totals, and prevents duplicate lines under concurrency', async () => {
    const { app, state } = buildStatefulCartEnv()

    // Concurrent adds of product 101 (available = 4): qty 2 + qty 2 -> total 4, 1 row; 3rd concurrent add -> 409
    const [r1, r2] = await Promise.all([
      request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER_A).send({ productId: 101, quantity: 2 }),
      request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER_A).send({ productId: 101, quantity: 2 }),
    ])
    expect(r1.status).toBe(201)
    expect(r2.status).toBe(201)
    expect(state.cartItems.filter((i) => i.productId === 101)).toHaveLength(1)
    expect(state.cartItems.find((i) => i.productId === 101).quantity).toBe(4)

    const cumOver = await request(app)
      .post('/api/v1/cart/items')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_A)
      .send({ productId: 101, quantity: 1 })
    expect(cumOver.status).toBe(409)

    // Add Seller B product 102 (qty 2 @ 1000000 paise)
    const multi = await request(app)
      .post('/api/v1/cart/items')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_A)
      .send({ productId: 102, quantity: 2 })
    expect(multi.status).toBe(201)
    expect(multi.body.data.sellerGroups).toHaveLength(2)
    expect(multi.body.data.summary.subtotalPaise).toBe(4 * 1450000 + 2 * 1000000)

    // Stock and reservedQty must remain completely untouched
    expect(state.products[101].stockOnHand).toBe(5)
    expect(state.products[101].reservedQty).toBe(1)
  })

  it('reflects price changes, marks unpublished items unavailable excluding them from subtotal, and allows removal and clear', async () => {
    const { app, state } = buildStatefulCartEnv()

    await request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER_A).send({ productId: 101, quantity: 2 })
    await request(app).post('/api/v1/cart/items').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER_A).send({ productId: 102, quantity: 1 })

    // Seller updates price on 101 and unpublishes 102
    state.products[101].pricePaise = 1500000
    state.products[102].publishedAt = null

    const cartRes = await request(app).get('/api/v1/cart').set('Cookie', COOKIE_BUYER_A)
    expect(cartRes.status).toBe(200)
    expect(cartRes.body.data.summary.unavailableItemCount).toBe(1)
    expect(cartRes.body.data.summary.isCartValid).toBe(false)
    expect(cartRes.body.data.summary.subtotalPaise).toBe(2 * 1500000)

    const unpubItem = cartRes.body.data.sellerGroups.flatMap((g) => g.items).find((i) => i.productId === 102)
    expect(unpubItem.isAvailable).toBe(false)

    // Buyer can remove unavailable item
    const delRes = await request(app)
      .delete(`/api/v1/cart/items/${unpubItem.id}`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_A)
    expect(delRes.status).toBe(200)
    expect(delRes.body.data.summary.totalLines).toBe(1)
    expect(delRes.body.data.summary.isCartValid).toBe(true)

    // Clear cart
    const clearRes = await request(app)
      .delete('/api/v1/cart')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER_A)
    expect(clearRes.status).toBe(200)
    expect(clearRes.body.data.summary.totalLines).toBe(0)
  })
})
