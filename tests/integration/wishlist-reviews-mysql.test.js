import 'dotenv/config'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import mysql from 'mysql2/promise'
import { createApp } from '../../src/app.js'
import { buildDbSecurityOptions } from '../../src/config/db-security.js'
import { hashPassword } from '../../src/modules/auth/password.js'

const TEST_DB_NAME = (process.env.TEST_DB_NAME || '').trim()
if (TEST_DB_NAME.toLowerCase() === 'aminoweb') {
  throw new Error('REFUSING TO RUN: TEST_DB_NAME must NOT target aminoweb. Configure aminoweb_test.')
}
const HAS_DEDICATED_TEST_DB = Boolean(TEST_DB_NAME)
const ORIGIN = 'http://127.0.0.1:5173'
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }

describe.skipIf(!HAS_DEDICATED_TEST_DB)('Step 2 MySQL integration: wishlist, verified reviews, moderation & advanced filters', () => {
  let pool
  let app
  let categoryId
  let brandId
  let buyer1UserId
  let buyer2UserId
  let sellerUserId
  let sellerProfileId
  let adminUserId
  let product1Id
  let product1Slug
  let product2Id
  let product2Slug
  let draftProductId
  let deliveredOrderId
  let deliveredSellerOrderId
  let pendingOrderId
  let pendingSellerOrderId
  let buyer1Cookie
  let buyer2Cookie
  let sellerCookie
  let adminCookie
  const ts = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`

  async function loginAs(email, password, portal) {
    const res = await request(app).post('/api/v1/auth/login').set('Origin', ORIGIN).send({ email, password, portal })
    expect(res.status).toBe(200)
    expect(res.headers['set-cookie']?.length).toBeGreaterThan(0)
    return res.headers['set-cookie'][0].split(';')[0]
  }

  beforeAll(async () => {
    if (TEST_DB_NAME !== 'aminoweb_test') {
      throw new Error(`Refusing to run MySQL integration test against non-test DB: ${TEST_DB_NAME}`)
    }

    pool = mysql.createPool({
      host: process.env.TEST_DB_HOST || '127.0.0.1',
      port: Number(process.env.TEST_DB_PORT || 3306),
      database: TEST_DB_NAME,
      user: process.env.TEST_DB_USER || 'aminoweb_test_app',
      password: process.env.TEST_DB_PASSWORD || '',
      charset: 'UTF8MB4_GENERAL_CI',
      connectionLimit: 5,
      ...buildDbSecurityOptions(process.env, { preferTestEnv: true }),
    })

    const [[idRow]] = await pool.query('SELECT DATABASE() AS db')
    if (idRow?.db !== 'aminoweb_test') {
      throw new Error(`Expected DATABASE() = aminoweb_test, got ${idRow?.db}`)
    }

    app = createApp({ pool, logger: quietLogger, appOrigin: ORIGIN })

    const pwHash = await hashPassword('Step2Pass#123')
    const [[cat]] = await pool.query('SELECT id FROM categories WHERE active = 1 ORDER BY id ASC LIMIT 1')
    categoryId = cat.id
    const [[br]] = await pool.query('SELECT id FROM brands WHERE active = 1 ORDER BY id ASC LIMIT 1')
    brandId = br?.id || null

    const [b1] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'buyer', 'active', 'Step2 Buyer One', NOW(3))`,
      [`s2-b1-${ts}@aminoweb.local`, pwHash],
    )
    buyer1UserId = b1.insertId

    const [b2] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'buyer', 'active', 'Step2 Buyer Two', NOW(3))`,
      [`s2-b2-${ts}@aminoweb.local`, pwHash],
    )
    buyer2UserId = b2.insertId

    const [s1] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'seller', 'active', 'Step2 Seller', NOW(3))`,
      [`s2-s1-${ts}@aminoweb.local`, pwHash],
    )
    sellerUserId = s1.insertId

    const [a1] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'admin', 'active', 'Step2 Admin', NOW(3))`,
      [`s2-a1-${ts}@aminoweb.local`, pwHash],
    )
    adminUserId = a1.insertId

    const [sp] = await pool.execute(
      `INSERT INTO seller_profiles (user_id, store_name, store_slug, business_name, business_type, state_code, kyc_status, kyc_submission_version)
       VALUES (?, ?, ?, ?, 'private_limited', 'MH', 'approved', 1)`,
      [sellerUserId, `Step2 Store ${ts}`, `step2-store-${ts}`, `Step2 Pvt Ltd ${ts}`],
    )
    sellerProfileId = sp.insertId

    await pool.execute(
      `INSERT INTO seller_categories (seller_id, category_id, status, approved_by, approved_at)
       VALUES (?, ?, 'approved', ?, NOW(3))`,
      [sellerProfileId, categoryId, adminUserId],
    )

    product1Slug = `step2-panel-${ts}`
    const [p1] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, brand_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, ?, 'Step2 solar panel', 1200000, 15, 0, 'approved', NOW(3))`,
      [sellerProfileId, categoryId, brandId, `Step2 Panel ${ts}`, product1Slug, `S2-P1-${ts}`],
    )
    product1Id = p1.insertId
    await pool.execute(
      `INSERT INTO product_specifications (product_id, spec_key, spec_value, unit, sort_order)
       VALUES (?, 'Cell Type', 'Mono PERC', NULL, 1)`,
      [product1Id],
    )

    product2Slug = `step2-panel-low-${ts}`
    const [p2] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, brand_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, ?, 'Step2 out of stock panel', 900000, 0, 0, 'approved', NOW(3))`,
      [sellerProfileId, categoryId, brandId, `Step2 OOS Panel ${ts}`, product2Slug, `S2-P2-${ts}`],
    )
    product2Id = p2.insertId

    const [pDraft] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, brand_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, ?, 'Step2 draft panel', 800000, 10, 0, 'draft', NULL)`,
      [sellerProfileId, categoryId, brandId, `Step2 Draft ${ts}`, `step2-draft-${ts}`, `S2-D1-${ts}`],
    )
    draftProductId = pDraft.insertId

    // Delivered paid order for buyer1 on product1
    const [o1] = await pool.execute(
      `INSERT INTO orders (order_no, buyer_id, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, grand_total_paise, payment_state, idempotency_key)
       VALUES (?, ?, ?, 'INR', 1200000, 0, 1200000, 'paid', ?)`,
      [`AW-S2D-${ts}`, buyer1UserId, JSON.stringify({ recipientName: 'Buyer One' }), `idem-s2d-${ts}`],
    )
    deliveredOrderId = o1.insertId
    const [so1] = await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
       VALUES (?, ?, ?, 'delivered', 1200000, 0, 500, 60000, 1140000)`,
      [deliveredOrderId, sellerProfileId, `AW-S2D-${ts}-S1`],
    )
    deliveredSellerOrderId = so1.insertId
    await pool.execute(
      `INSERT INTO order_items (seller_order_id, product_id, title_snapshot, sku_snapshot, unit_price_paise, quantity, line_total_paise)
       VALUES (?, ?, 'Step2 Panel', ?, 1200000, 1, 1200000)`,
      [deliveredSellerOrderId, product1Id, `S2-P1-${ts}`],
    )

    // Unpaid/undelivered order for buyer2 on product1
    const [o2] = await pool.execute(
      `INSERT INTO orders (order_no, buyer_id, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, grand_total_paise, payment_state, idempotency_key)
       VALUES (?, ?, ?, 'INR', 1200000, 0, 1200000, 'pending', ?)`,
      [`AW-S2P-${ts}`, buyer2UserId, JSON.stringify({ recipientName: 'Buyer Two' }), `idem-s2p-${ts}`],
    )
    pendingOrderId = o2.insertId
    const [so2] = await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
       VALUES (?, ?, ?, 'awaiting_payment', 1200000, 0, 500, 60000, 1140000)`,
      [pendingOrderId, sellerProfileId, `AW-S2P-${ts}-S1`],
    )
    pendingSellerOrderId = so2.insertId
    await pool.execute(
      `INSERT INTO order_items (seller_order_id, product_id, title_snapshot, sku_snapshot, unit_price_paise, quantity, line_total_paise)
       VALUES (?, ?, 'Step2 Panel', ?, 1200000, 1, 1200000)`,
      [pendingSellerOrderId, product1Id, `S2-P1-${ts}`],
    )

    buyer1Cookie = await loginAs(`s2-b1-${ts}@aminoweb.local`, 'Step2Pass#123', 'buyer')
    buyer2Cookie = await loginAs(`s2-b2-${ts}@aminoweb.local`, 'Step2Pass#123', 'buyer')
    sellerCookie = await loginAs(`s2-s1-${ts}@aminoweb.local`, 'Step2Pass#123', 'seller')
    adminCookie = await loginAs(`s2-a1-${ts}@aminoweb.local`, 'Step2Pass#123', 'admin')
  })

  afterAll(async () => {
    if (!pool) return
    await pool.execute('DELETE FROM product_reviews WHERE product_id IN (?, ?, ?)', [product1Id, product2Id, draftProductId]).catch(() => {})
    await pool.execute('DELETE FROM wishlists WHERE buyer_id IN (?, ?)', [buyer1UserId, buyer2UserId]).catch(() => {})
    await pool.execute('DELETE FROM order_items WHERE seller_order_id IN (?, ?)', [deliveredSellerOrderId, pendingSellerOrderId]).catch(() => {})
    await pool.execute('DELETE FROM seller_orders WHERE id IN (?, ?)', [deliveredSellerOrderId, pendingSellerOrderId]).catch(() => {})
    await pool.execute('DELETE FROM orders WHERE id IN (?, ?)', [deliveredOrderId, pendingOrderId]).catch(() => {})
    await pool.execute('DELETE FROM product_specifications WHERE product_id IN (?, ?, ?)', [product1Id, product2Id, draftProductId]).catch(() => {})
    await pool.execute('DELETE FROM products WHERE id IN (?, ?, ?)', [product1Id, product2Id, draftProductId]).catch(() => {})
    await pool.execute('DELETE FROM seller_categories WHERE seller_id = ?', [sellerProfileId]).catch(() => {})
    await pool.execute('DELETE FROM seller_profiles WHERE id = ?', [sellerProfileId]).catch(() => {})
    await pool.execute('DELETE FROM sessions WHERE user_id IN (?, ?, ?, ?)', [buyer1UserId, buyer2UserId, sellerUserId, adminUserId]).catch(() => {})
    await pool.execute('DELETE FROM users WHERE id IN (?, ?, ?, ?)', [buyer1UserId, buyer2UserId, sellerUserId, adminUserId]).catch(() => {})
    await pool.end()
  })

  it('persists buyer wishlist across app restarts, prevents duplicates, and isolates buyers', async () => {
    const unauth = await request(app).get('/api/v1/buyer/wishlist')
    expect(unauth.status).toBe(401)

    const sellerRes = await request(app).post(`/api/v1/buyer/wishlist/${product1Id}`).set('Origin', ORIGIN).set('Cookie', sellerCookie)
    expect(sellerRes.status).toBe(403)

    const add1 = await request(app).post(`/api/v1/buyer/wishlist/${product1Id}`).set('Origin', ORIGIN).set('Cookie', buyer1Cookie)
    expect(add1.status).toBe(201)

    const addDup = await request(app).post(`/api/v1/buyer/wishlist/${product1Id}`).set('Origin', ORIGIN).set('Cookie', buyer1Cookie)
    expect(addDup.status).toBe(200)
    expect(addDup.body.data.alreadySaved).toBe(true)

    const addDraft = await request(app).post(`/api/v1/buyer/wishlist/${draftProductId}`).set('Origin', ORIGIN).set('Cookie', buyer1Cookie)
    expect(addDraft.status).toBe(404)

    // Re-instantiate app to simulate restart
    const restartedApp = createApp({ pool, logger: quietLogger, appOrigin: ORIGIN })
    const list1 = await request(restartedApp).get('/api/v1/buyer/wishlist').set('Cookie', buyer1Cookie)
    expect(list1.status).toBe(200)
    expect(list1.body.data.productIds).toContain(product1Id)

    const list2 = await request(restartedApp).get('/api/v1/buyer/wishlist').set('Cookie', buyer2Cookie)
    expect(list2.status).toBe(200)
    expect(list2.body.data.productIds).not.toContain(product1Id)

    const del = await request(restartedApp).delete(`/api/v1/buyer/wishlist/${product1Id}`).set('Origin', ORIGIN).set('Cookie', buyer1Cookie)
    expect(del.status).toBe(200)
  })

  it('enforces verified-purchase reviews, editing without bypassing moderation, and public privacy', async () => {
    // Buyer2 only has unpaid/awaiting_payment order -> 403
    const unverified = await request(app)
      .post(`/api/v1/buyer/products/${product1Id}/reviews`)
      .set('Origin', ORIGIN)
      .set('Cookie', buyer2Cookie)
      .send({ rating: 5, title: 'Unpaid', comment: 'Should be rejected' })
    expect(unverified.status).toBe(403)

    // Buyer1 has paid + delivered order -> 201
    const created = await request(app)
      .post(`/api/v1/buyer/products/${product1Id}/reviews`)
      .set('Origin', ORIGIN)
      .set('Cookie', buyer1Cookie)
      .send({ rating: 5, title: 'Solid Panel', comment: 'Great output' })
    expect(created.status).toBe(201)
    const reviewId = created.body.data.review.id

    // Duplicate -> 409
    const dup = await request(app)
      .post(`/api/v1/buyer/products/${product1Id}/reviews`)
      .set('Origin', ORIGIN)
      .set('Cookie', buyer1Cookie)
      .send({ rating: 4 })
    expect(dup.status).toBe(409)

    // Public reviews hide confidential email/phone
    const pub1 = await request(app).get(`/api/v1/catalog/products/${product1Slug}/reviews`)
    expect(pub1.status).toBe(200)
    expect(pub1.body.data.summary.avgRating).toBe(5)
    expect(pub1.body.data.items[0].email).toBeUndefined()
    expect(pub1.body.data.items[0].phone).toBeUndefined()

    // Admin hides review
    const hideRes = await request(app)
      .patch(`/api/v1/admin/reviews/${reviewId}/moderate`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookie)
      .send({ status: 'hidden', moderationNote: 'Test moderation' })
    expect(hideRes.status).toBe(200)

    // Buyer edits review -> must NOT bypass hidden status
    const editRes = await request(app)
      .patch(`/api/v1/buyer/reviews/${reviewId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', buyer1Cookie)
      .send({ rating: 4, title: 'Edited while hidden' })
    expect(editRes.status).toBe(200)
    expect(editRes.body.data.review.status).toBe('hidden')

    const pubHidden = await request(app).get(`/api/v1/catalog/products/${product1Slug}/reviews`)
    expect(pubHidden.body.data.summary.reviewCount).toBe(0)

    // Admin republishes
    const pubRes = await request(app)
      .patch(`/api/v1/admin/reviews/${reviewId}/moderate`)
      .set('Origin', ORIGIN)
      .set('Cookie', adminCookie)
      .send({ status: 'published', moderationNote: 'Restored' })
    expect(pubRes.status).toBe(200)
  })

  it('filters and sorts public catalogue by spec, rating, stock, and excludes drafts', async () => {
    const res = await request(app).get(
      `/api/v1/catalog/products?q=${encodeURIComponent(ts)}&inStock=true&minRating=4&specKey=Cell%20Type&specValue=Mono&sort=rating_desc`,
    )
    expect(res.status).toBe(200)
    expect(res.body.data.items.some((i) => i.id === product1Id)).toBe(true)
    expect(res.body.data.items.some((i) => i.id === product2Id)).toBe(false)
    expect(res.body.data.items.some((i) => i.id === draftProductId)).toBe(false)
  })
})
