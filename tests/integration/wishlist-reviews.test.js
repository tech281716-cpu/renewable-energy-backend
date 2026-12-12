import crypto from 'node:crypto'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { catalogProductsQuerySchema } from '../../src/modules/catalog/catalog.validators.js'

const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const ORIGIN = 'http://127.0.0.1:5173'

const BUYER1_TOKEN = 'a'.repeat(64)
const BUYER2_TOKEN = 'b'.repeat(64)
const SELLER1_TOKEN = 'c'.repeat(64)
const ADMIN1_TOKEN = 'd'.repeat(64)

function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex')
}

function makeMockPool() {
  const buyer1 = { id: 101, role: 'buyer', status: 'active', full_name: 'Asha Buyer', email: 'asha@example.com' }
  const buyer2 = { id: 102, role: 'buyer', status: 'active', full_name: 'Rohan Buyer', email: 'rohan@example.com' }
  const seller1 = { id: 201, role: 'seller', status: 'active', full_name: 'Solar Seller', email: 'seller@example.com' }
  const admin1 = { id: 301, role: 'admin', status: 'active', full_name: 'Super Admin', email: 'admin@example.com' }

  const users = new Map([
    [101, buyer1],
    [102, buyer2],
    [201, seller1],
    [301, admin1],
  ])

  const sessions = new Map([
    [hashToken(BUYER1_TOKEN), { id: 1, user_id: 101, session_version: 1, role: 'buyer', status: 'active' }],
    [hashToken(BUYER2_TOKEN), { id: 2, user_id: 102, session_version: 1, role: 'buyer', status: 'active' }],
    [hashToken(SELLER1_TOKEN), { id: 3, user_id: 201, session_version: 1, role: 'seller', status: 'active' }],
    [hashToken(ADMIN1_TOKEN), { id: 4, user_id: 301, session_version: 1, role: 'admin', status: 'active' }],
  ])

  const products = new Map([
    [
      501,
      {
        id: 501,
        slug: 'solar-panel-550w',
        title: 'Solar Panel 550W Mono',
        shortSummary: 'High efficiency mono-PERC solar panel',
        pricePaise: 1450000,
        stockOnHand: 12,
        reservedQty: 0,
        productStatus: 'approved',
        publishedAt: '2026-12-01T10:00:00.000Z',
        brandId: 1,
        categoryName: 'Solar Panels',
        categorySlug: 'solar-panels',
        categoryActive: true,
        brandName: 'SunCore',
        brandActive: true,
        storeName: 'GreenWatt Store',
        sellerKycStatus: 'approved',
        sellerUserStatus: 'active',
        sellerCategoryApproved: true,
        primaryImageId: 901,
      },
    ],
    [
      502,
      {
        id: 502,
        slug: 'retired-inverter-3kw',
        title: 'Retired Inverter 3kW',
        shortSummary: 'Currently unpublished product',
        pricePaise: 3200000,
        stockOnHand: 0,
        reservedQty: 0,
        productStatus: 'draft',
        publishedAt: null,
        brandId: 1,
        categoryName: 'Inverters',
        categorySlug: 'inverters',
        categoryActive: true,
        brandName: 'SunCore',
        brandActive: true,
        storeName: 'GreenWatt Store',
        sellerKycStatus: 'approved',
        sellerUserStatus: 'active',
        sellerCategoryApproved: true,
        primaryImageId: null,
      },
    ],
  ])

  const wishlists = []
  let nextWishlistId = 1

  const deliveredPurchases = new Set(['101:501']) // buyer 101 has delivered order for product 501
  const reviews = []
  let nextReviewId = 1
  const auditLogs = []

  const pool = {
    async query(sql, params = []) {
      const q = String(sql)

      if (q.includes('FROM sessions s') && q.includes('WHERE s.token_hash = ?')) {
        const s = sessions.get(params[0])
        if (!s) return [[]]
        const u = users.get(s.user_id)
        return [[{
          sessionId: s.id,
          userId: u.id,
          role: u.role,
          userStatus: u.status,
          fullName: u.full_name,
          email: u.email,
          expiresAt: new Date(Date.now() + 3600_000),
          revokedAt: null,
        }]]
      }

      if (q.includes('FROM information_schema.TABLES')) {
        return [[{ ok: 1 }]]
      }

      // Wishlist SQL handlers
      if (q.includes('FROM products p') && q.includes('WHERE p.id = ? AND')) {
        const product = products.get(Number(params[0]))
        if (!product || product.productStatus !== 'approved' || !product.publishedAt) return [[]]
        return [[{ id: product.id, slug: product.slug, title: product.title }]]
      }

      if (q.startsWith('INSERT IGNORE INTO wishlists')) {
        const [buyerId, productId] = params.map(Number)
        const exists = wishlists.some((w) => w.buyerId === buyerId && w.productId === productId)
        if (exists) return [{ affectedRows: 0 }]
        wishlists.push({ id: nextWishlistId++, buyerId, productId, createdAt: new Date().toISOString() })
        return [{ affectedRows: 1 }]
      }

      if (q.startsWith('DELETE FROM wishlists')) {
        const [buyerId, productId] = params.map(Number)
        const before = wishlists.length
        for (let i = wishlists.length - 1; i >= 0; i -= 1) {
          if (wishlists[i].buyerId === buyerId && wishlists[i].productId === productId) {
            wishlists.splice(i, 1)
          }
        }
        return [{ affectedRows: before - wishlists.length }]
      }

      if (q.includes('FROM wishlists w')) {
        const buyerId = Number(params[0])
        const rows = wishlists
          .filter((w) => w.buyerId === buyerId)
          .map((w) => {
            const p = products.get(w.productId)
            return {
              wishlistId: w.id,
              productId: p.id,
              addedAt: w.createdAt,
              slug: p.slug,
              title: p.title,
              shortSummary: p.shortSummary,
              pricePaise: p.pricePaise,
              stockOnHand: p.stockOnHand,
              reservedQty: p.reservedQty,
              productStatus: p.productStatus,
              publishedAt: p.publishedAt,
              brandId: p.brandId,
              categoryName: p.categoryName,
              categorySlug: p.categorySlug,
              categoryActive: p.categoryActive,
              brandName: p.brandName,
              brandActive: p.brandActive,
              storeName: p.storeName,
              sellerKycStatus: p.sellerKycStatus,
              sellerUserStatus: p.sellerUserStatus,
              sellerCategoryApproved: p.sellerCategoryApproved,
              primaryImageId: p.primaryImageId,
            }
          })
        return [rows]
      }

      // Reviews SQL handlers
      if (q.includes('FROM products p') && q.includes('p.slug = ?')) {
        const slug = params[0]
        const product = [...products.values()].find((p) => p.slug === slug && p.productStatus === 'approved' && p.publishedAt)
        return [product ? [{ id: product.id, slug: product.slug, title: product.title }] : []]
      }

      if (q.includes('FROM seller_orders so') && q.includes("so.status IN ('delivered', 'completed')")) {
        const [buyerId, productId] = params.map(Number)
        if (deliveredPurchases.has(`${buyerId}:${productId}`)) {
          return [[{ sellerOrderId: 7001 }]]
        }
        return [[]]
      }

      if (q.includes('FROM product_reviews') && q.includes('WHERE buyer_id = ? AND product_id = ?')) {
        const [buyerId, productId] = params.map(Number)
        const found = reviews.find((r) => r.buyerId === buyerId && r.productId === productId)
        return [found ? [found] : []]
      }

      if (q.includes('FROM product_reviews') && q.includes('WHERE id = ? AND buyer_id = ?')) {
        const [reviewId, buyerId] = params.map(Number)
        const found = reviews.find((r) => r.id === reviewId && r.buyerId === buyerId)
        return [found ? [found] : []]
      }

      if (q.startsWith('INSERT INTO product_reviews')) {
        const [productId, buyerId, sellerOrderId, rating, title, comment] = params
        const review = {
          id: nextReviewId++,
          productId: Number(productId),
          buyerId: Number(buyerId),
          sellerOrderId: Number(sellerOrderId),
          rating: Number(rating),
          title,
          comment,
          status: 'published',
          moderationNote: null,
          moderatedBy: null,
          moderatedAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        reviews.push(review)
        return [{ insertId: review.id }]
      }

      if (q.startsWith('UPDATE product_reviews') && q.includes('WHERE id = ? AND buyer_id = ?')) {
        const [rating, title, comment, reviewId, buyerId] = params
        const found = reviews.find((r) => r.id === Number(reviewId) && r.buyerId === Number(buyerId))
        if (!found) return [{ affectedRows: 0 }]
        found.rating = Number(rating)
        found.title = title
        found.comment = comment
        found.updatedAt = new Date().toISOString()
        return [{ affectedRows: 1 }]
      }

      if (q.includes('AVG(rating)')) {
        const productId = Number(params[0])
        const pub = reviews.filter((r) => r.productId === productId && r.status === 'published')
        const count = pub.length
        const avg = count ? Number((pub.reduce((s, r) => s + r.rating, 0) / count).toFixed(1)) : 0
        return [[{
          avgRating: avg,
          reviewCount: count,
          rating5: pub.filter((r) => r.rating === 5).length,
          rating4: pub.filter((r) => r.rating === 4).length,
          rating3: pub.filter((r) => r.rating === 3).length,
          rating2: pub.filter((r) => r.rating === 2).length,
          rating1: pub.filter((r) => r.rating === 1).length,
        }]]
      }

      if (q.includes('FROM product_reviews pr') && q.includes("WHERE pr.product_id = ? AND pr.status = 'published'")) {
        const productId = Number(params[0])
        const pub = reviews
          .filter((r) => r.productId === productId && r.status === 'published')
          .map((r) => ({
            id: r.id,
            productId: r.productId,
            rating: r.rating,
            title: r.title,
            comment: r.comment,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
            buyerName: users.get(r.buyerId)?.full_name || 'Verified Buyer',
          }))
        return [pub]
      }

      if (q.includes('SELECT COUNT(*) AS total') && q.includes('FROM product_reviews pr')) {
        return [[{ total: reviews.length }]]
      }

      if (q.includes('FROM product_reviews pr') && q.includes('INNER JOIN products p')) {
        return [reviews.map((r) => ({
          ...r,
          productTitle: products.get(r.productId)?.title || 'Product',
          productSlug: products.get(r.productId)?.slug || 'product',
          buyerName: users.get(r.buyerId)?.full_name || 'Buyer',
        }))]
      }

      if (q.includes('FROM product_reviews') && q.includes('WHERE id = ?')) {
        const found = reviews.find((r) => r.id === Number(params[0]))
        return [found ? [{ id: found.id, productId: found.productId, buyerId: found.buyerId, status: found.status, moderationNote: found.moderationNote }] : []]
      }

      if (q.startsWith('UPDATE product_reviews') && q.includes('SET status = ?')) {
        const [status, moderationNote, adminUserId, reviewId] = params
        const found = reviews.find((r) => r.id === Number(reviewId))
        if (!found) return [{ affectedRows: 0 }]
        found.status = status
        found.moderationNote = moderationNote
        found.moderatedBy = Number(adminUserId)
        found.moderatedAt = new Date().toISOString()
        return [{ affectedRows: 1 }]
      }

      if (q.startsWith('INSERT INTO audit_logs')) {
        auditLogs.push({ actorId: params[0], action: params[1], entityType: params[2], entityId: params[3] })
        return [{ insertId: auditLogs.length }]
      }

      return [[]]
    },
  }

  return { pool, wishlists, reviews, auditLogs, products }
}

describe('Phase 5 wishlist, verified-purchase reviews, moderation, and catalog filter validators', () => {
  afterEach(() => vi.clearAllMocks())

  it('enforces buyer wishlist ownership, idempotent deduplication, unavailable product display, and removal', async () => {
    const { pool, wishlists } = makeMockPool()
    const app = createApp({ pool, logger: quietLogger, appOrigin: ORIGIN })

    // Unauthenticated rejected
    const unauth = await request(app).get('/api/v1/buyer/wishlist')
    expect(unauth.status).toBe(401)

    // Seller rejected
    const sellerAdd = await request(app)
      .post('/api/v1/buyer/wishlist/501')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${SELLER1_TOKEN}`)
    expect(sellerAdd.status).toBe(403)

    // Buyer adds visible product 501 twice (no duplicate)
    const add1 = await request(app)
      .post('/api/v1/buyer/wishlist/501')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER1_TOKEN}`)
    expect(add1.status).toBe(201)
    expect(add1.body.data.added).toBe(true)

    const add2 = await request(app)
      .post('/api/v1/buyer/wishlist/501')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER1_TOKEN}`)
    expect(add2.status).toBe(200)
    expect(add2.body.data.alreadySaved).toBe(true)
    expect(wishlists).toHaveLength(1)

    // Cannot add unpublished product 502
    const addDraft = await request(app)
      .post('/api/v1/buyer/wishlist/502')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER1_TOKEN}`)
    expect(addDraft.status).toBe(404)

    // Simulate an already-wishlisted product later becoming unpublished
    wishlists.push({ id: 99, buyerId: 101, productId: 502, createdAt: new Date().toISOString() })

    const listRes = await request(app)
      .get('/api/v1/buyer/wishlist')
      .set('Cookie', `aminoweb_sid=${BUYER1_TOKEN}`)
    expect(listRes.status).toBe(200)
    expect(listRes.body.data.items).toHaveLength(2)
    expect(listRes.body.data.items.find((i) => i.productId === 502)?.availability.kind).toBe('unavailable')

    // Other buyer cannot see buyer1's wishlist
    const listOther = await request(app)
      .get('/api/v1/buyer/wishlist')
      .set('Cookie', `aminoweb_sid=${BUYER2_TOKEN}`)
    expect(listOther.status).toBe(200)
    expect(listOther.body.data.items).toHaveLength(0)

    // Buyer1 removes 501
    const removeRes = await request(app)
      .delete('/api/v1/buyer/wishlist/501')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER1_TOKEN}`)
    expect(removeRes.status).toBe(200)
    expect(removeRes.body.data.removed).toBe(true)
  })

  it('enforces verified-purchase reviews, prevents duplicates/unauthorized edits, and supports admin moderation', async () => {
    const { pool, auditLogs } = makeMockPool()
    const app = createApp({ pool, logger: quietLogger, appOrigin: ORIGIN })

    // Buyer2 has NOT purchased/received product 501 -> 403
    const unverifiedRes = await request(app)
      .post('/api/v1/buyer/products/501/reviews')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER2_TOKEN}`)
      .send({ rating: 5, title: 'Great', comment: 'Trying without buying' })
    expect(unverifiedRes.status).toBe(403)
    expect(unverifiedRes.body.error.code).toBe('verified_purchase_required')

    // Buyer1 HAS delivered order -> 201
    const createRes = await request(app)
      .post('/api/v1/buyer/products/501/reviews')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER1_TOKEN}`)
      .send({ rating: 5, title: 'Solid output', comment: 'Generates rated power cleanly.' })
    expect(createRes.status).toBe(201)
    const reviewId = createRes.body.data.review.id

    // Duplicate review -> 409
    const dupRes = await request(app)
      .post('/api/v1/buyer/products/501/reviews')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER1_TOKEN}`)
      .send({ rating: 4, title: 'Second try' })
    expect(dupRes.status).toBe(409)

    // Buyer2 cannot edit Buyer1's review -> 404
    const unauthEdit = await request(app)
      .patch(`/api/v1/buyer/reviews/${reviewId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER2_TOKEN}`)
      .send({ rating: 1, title: 'Hijack' })
    expect(unauthEdit.status).toBe(404)

    // Buyer1 edits own review -> 200
    const editRes = await request(app)
      .patch(`/api/v1/buyer/reviews/${reviewId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${BUYER1_TOKEN}`)
      .send({ rating: 4, title: 'Updated rating', comment: 'Still great after 2 weeks.' })
    expect(editRes.status).toBe(200)
    expect(editRes.body.data.review.rating).toBe(4)

    // Public reviews endpoint returns updated rating summary
    const pubBefore = await request(app).get('/api/v1/catalog/products/solar-panel-550w/reviews')
    expect(pubBefore.status).toBe(200)
    expect(pubBefore.body.data.summary.avgRating).toBe(4)
    expect(pubBefore.body.data.summary.reviewCount).toBe(1)

    // Admin cannot hide without moderation note
    const badMod = await request(app)
      .patch(`/api/v1/admin/reviews/${reviewId}/moderate`)
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${ADMIN1_TOKEN}`)
      .send({ status: 'hidden', moderationNote: '' })
    expect(badMod.status).toBe(422)

    // Admin hides review with note -> audit logged & hidden from public endpoint
    const modRes = await request(app)
      .patch(`/api/v1/admin/reviews/${reviewId}/moderate`)
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${ADMIN1_TOKEN}`)
      .send({ status: 'hidden', moderationNote: 'Contains off-topic spam' })
    expect(modRes.status).toBe(200)
    expect(auditLogs.some((l) => l.action === 'review_hidden')).toBe(true)

    const pubAfter = await request(app).get('/api/v1/catalog/products/solar-panel-550w/reviews')
    expect(pubAfter.status).toBe(200)
    expect(pubAfter.body.data.summary.reviewCount).toBe(0)
    expect(pubAfter.body.data.items).toHaveLength(0)
  })

  it('validates advanced catalog filters (minRating, specKey, specValue, rating_desc)', () => {
    const parsed = catalogProductsQuerySchema.parse({
      minRating: '4',
      specKey: 'Cell Type',
      specValue: 'Mono PERC',
      sort: 'rating_desc',
    })
    expect(parsed.minRating).toBe(4)
    expect(parsed.specKey).toBe('Cell Type')
    expect(parsed.specValue).toBe('Mono PERC')
    expect(parsed.sort).toBe('rating_desc')
  })
})
