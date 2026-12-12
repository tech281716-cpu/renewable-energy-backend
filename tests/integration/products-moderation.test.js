import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { evaluateProductPurchaseEligibility, evaluateProductVisibility } from '../../src/modules/products/product-eligibility.js'
import { createPrivateStorage } from '../../src/services/storage/private-storage.js'

const ORIGIN = 'http://127.0.0.1:5173'
const COOKIE_SELLER_A = `aminoweb_sid=${'a'.repeat(64)}`
const COOKIE_SELLER_B = `aminoweb_sid=${'b'.repeat(64)}`
const COOKIE_UNAPPROVED = `aminoweb_sid=${'e'.repeat(64)}`
const COOKIE_BUYER = `aminoweb_sid=${'c'.repeat(64)}`
const COOKIE_ADMIN = `aminoweb_sid=${'d'.repeat(64)}`
const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

// Minimal valid 1x1 PNG with IHDR (width=1, height=1)
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
])
const FAKE_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')

describe('Phase 10A seller product management, media, inventory, moderation, and eligibility', () => {
  let tempRoot = ''

  afterEach(() => vi.clearAllMocks())

  afterAll(async () => {
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true })
    }
  })

  function buildStatefulEnv({ failOnImageInsert = false, failOnApproveNotif = false } = {}) {
    const state = {
      users: {
        1: { id: 1, email: 'sellera@example.com', fullName: 'Seller A', role: 'seller', status: 'active' },
        2: { id: 2, email: 'sellerb@example.com', fullName: 'Seller B', role: 'seller', status: 'active' },
        3: { id: 3, email: 'buyer@example.com', fullName: 'Buyer', role: 'buyer', status: 'active' },
        4: { id: 4, email: 'unapproved@example.com', fullName: 'Unapproved Seller', role: 'seller', status: 'active' },
        9: { id: 9, email: 'admin@aminoweb.local', fullName: 'Admin', role: 'admin', status: 'active' },
      },
      sellers: {
        11: { id: 11, userId: 1, storeName: 'Alpha Solar', businessName: 'Alpha Solar Pvt Ltd', kycStatus: 'approved', stateCode: 'MH' },
        22: { id: 22, userId: 2, storeName: 'Beta Wind', businessName: 'Beta Wind LLP', kycStatus: 'approved', stateCode: 'KA' },
        44: { id: 44, userId: 4, storeName: 'Pending Solar', businessName: 'Pending Solar Ltd', kycStatus: 'draft', stateCode: 'GJ' },
      },
      categories: {
        1: { id: 1, parentId: null, name: 'Solar Panels', slug: 'solar-panels', description: 'PV', sortOrder: 1, active: true },
        2: { id: 2, parentId: null, name: 'Inactive Cat', slug: 'inactive-cat', description: 'Old', sortOrder: 2, active: false },
      },
      brands: {
        1: { id: 1, name: 'SunPeak', slug: 'sunpeak', active: true },
        2: { id: 2, name: 'InactiveBrand', slug: 'inactive-brand', active: false },
      },
      subsidySchemes: {
        1: {
          id: 1,
          name: 'PM Surya Ghar',
          slug: 'pm-surya-ghar',
          authority: 'MNRE',
          amountText: 'Up to INR 78,000',
          officialUrl: 'https://pmsuryaghar.gov.in',
          active: true,
        },
      },
      products: {},
      productImages: [],
      productSpecs: [],
      productSubsidies: [],
      notifications: [],
      auditLogs: [],
      nextProductId: 100,
      nextImageId: 500,
      nextSpecId: 700,
    }

    function sellerByUser(userId) {
      return Object.values(state.sellers).find((s) => s.userId === userId) || null
    }

    let snapshot = null

    async function runSql(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim()

      // Auth session lookup
      if (normalized.includes('FROM sessions s INNER JOIN users u ON u.id = s.user_id')) {
        const tokenHash = params[0]
        const cookieMap = {
          a: state.users[1],
          b: state.users[2],
          c: state.users[3],
          e: state.users[4],
          d: state.users[9],
        }
        // Derive user from request cookie via tokenHash not trivial without knowing hash, so map by SHA256
        const cryptoMod = await import('node:crypto')
        for (const [ch, user] of Object.entries(cookieMap)) {
          const h = cryptoMod.createHash('sha256').update(ch.repeat(64)).digest('hex')
          if (h === tokenHash) {
            return [[{
              sessionId: `sess-${user.id}`,
              expiresAt: new Date(Date.now() + 3600_000),
              userId: user.id,
              email: user.email,
              fullName: user.fullName,
              role: user.role,
              userStatus: user.status,
              sellerProfileId: sellerByUser(user.id)?.id || null,
              storeName: sellerByUser(user.id)?.storeName || null,
              kycStatus: sellerByUser(user.id)?.kycStatus || null,
            }]]
          }
        }
        return [[]]
      }

      if (normalized.startsWith('UPDATE sessions SET last_seen_at')) return [{ affectedRows: 1 }]

      // Catalog options
      if (normalized.includes('FROM categories WHERE active = TRUE')) {
        return [Object.values(state.categories).filter((c) => c.active)]
      }
      if (normalized.includes('FROM brands WHERE active = TRUE')) {
        return [Object.values(state.brands).filter((b) => b.active)]
      }
      if (normalized.includes('FROM subsidy_schemes WHERE active = TRUE')) {
        return [Object.values(state.subsidySchemes).filter((s) => s.active)]
      }

      // Single category / brand / subsidy lookup
      if (normalized.startsWith('SELECT id, active FROM categories WHERE id = ?')) {
        const cat = state.categories[Number(params[0])]
        return [cat ? [cat] : []]
      }
      if (normalized.startsWith('SELECT id, active FROM brands WHERE id = ?')) {
        const b = state.brands[Number(params[0])]
        return [b ? [b] : []]
      }
      if (normalized.startsWith('SELECT id, active FROM subsidy_schemes WHERE id = ?')) {
        const s = state.subsidySchemes[Number(params[0])]
        return [s ? [s] : []]
      }

      // Seller category permission check
      if (normalized.includes('FROM seller_categories sc INNER JOIN categories c ON c.id = sc.category_id')) {
        const [sid, cid] = params
        if (Number(sid) === 11 && Number(cid) === 1) return [[{ id: 1 }]]
        return [[]]
      }

      // Product row lookup
      if (normalized.includes('FROM products p INNER JOIN categories c ON c.id = p.category_id')) {
        const p = state.products[Number(params[0])]
        if (!p) return [[]]
        const c = state.categories[p.categoryId]
        const b = p.brandId ? state.brands[p.brandId] : null
        const sp = state.sellers[p.sellerId]
        const u = state.users[sp.userId]
        return [[{
          ...p,
          categoryName: c.name,
          categoryActive: c.active,
          brandName: b?.name || null,
          brandActive: b ? b.active : true,
          sellerUserId: sp.userId,
          storeName: sp.storeName,
          businessName: sp.businessName,
          sellerKycStatus: sp.kycStatus,
          sellerStateCode: sp.stateCode,
          sellerUserStatus: u.status,
          sellerEmail: u.email,
          sellerOwnerName: u.fullName,
          sellerCategoryApproved: p.sellerId === 11 && p.categoryId === 1,
        }]]
      }

      // Create product
      if (normalized.startsWith('INSERT INTO products (')) {
        const [
          sellerId, categoryId, brandId, sku, slug, title, shortSummary, description,
          pricePaise, stockOnHand, warrantyMonths, capacityValue, capacityUnit,
        ] = params
        const dupSku = Object.values(state.products).find((p) => p.sellerId === sellerId && p.sku === sku)
        if (dupSku) {
          const err = new Error("Duplicate entry for key 'uq_products_seller_sku'")
          err.code = 'ER_DUP_ENTRY'
          throw err
        }
        const id = state.nextProductId++
        const now = new Date()
        state.products[id] = {
          id,
          sellerId,
          categoryId,
          brandId,
          sku,
          slug,
          title,
          shortSummary,
          description,
          pricePaise,
          stockOnHand,
          reservedQty: 0,
          warrantyMonths,
          capacityValue,
          capacityUnit,
          status: 'draft',
          reviewNote: null,
          reviewedBy: null,
          reviewedAt: null,
          publishedAt: null,
          createdAt: now,
          updatedAt: now,
        }
        return [{ insertId: id, affectedRows: 1 }]
      }

      // Update product fields
      if (normalized.startsWith('UPDATE products SET category_id = ?')) {
        const [
          categoryId, brandId, sku, title, shortSummary, description,
          pricePaise, warrantyMonths, capacityValue, capacityUnit, status, publishedAt, id,
        ] = params
        const p = state.products[Number(id)]
        const dupSku = Object.values(state.products).find((other) => other.id !== p.id && other.sellerId === p.sellerId && other.sku === sku)
        if (dupSku) {
          const err = new Error("Duplicate entry for key 'uq_products_seller_sku'")
          err.code = 'ER_DUP_ENTRY'
          throw err
        }
        Object.assign(p, {
          categoryId, brandId, sku, title, shortSummary, description,
          pricePaise, warrantyMonths, capacityValue, capacityUnit, status, publishedAt,
          updatedAt: new Date(p.updatedAt.getTime() + 1000),
        })
        return [{ affectedRows: 1 }]
      }

      if (normalized.startsWith("UPDATE products SET status = 'draft', published_at = NULL WHERE id = ?")) {
        const p = state.products[Number(params[0])]
        p.status = 'draft'
        p.publishedAt = null
        p.updatedAt = new Date(p.updatedAt.getTime() + 1000)
        return [{ affectedRows: 1 }]
      }

      if (normalized.startsWith('UPDATE products SET stock_on_hand = ? WHERE id = ?')) {
        const [stockOnHand, id] = params
        state.products[Number(id)].stockOnHand = stockOnHand
        return [{ affectedRows: 1 }]
      }

      if (normalized.startsWith("UPDATE products SET status = 'pending_review'")) {
        const p = state.products[Number(params[0])]
        p.status = 'pending_review'
        p.reviewNote = null
        p.publishedAt = null
        p.updatedAt = new Date(p.updatedAt.getTime() + 1000)
        return [{ affectedRows: 1 }]
      }

      if (normalized.startsWith("UPDATE products SET status = 'approved'")) {
        const [note, reviewedBy, id] = params
        const p = state.products[Number(id)]
        p.status = 'approved'
        p.reviewNote = note
        p.reviewedBy = reviewedBy
        p.reviewedAt = new Date()
        p.publishedAt = null
        p.updatedAt = new Date(p.updatedAt.getTime() + 1000)
        return [{ affectedRows: 1 }]
      }

      if (normalized.startsWith("UPDATE products SET status = 'rejected'")) {
        const [note, reviewedBy, id] = params
        const p = state.products[Number(id)]
        p.status = 'rejected'
        p.reviewNote = note
        p.reviewedBy = reviewedBy
        p.reviewedAt = new Date()
        p.publishedAt = null
        p.updatedAt = new Date(p.updatedAt.getTime() + 1000)
        return [{ affectedRows: 1 }]
      }

      if (normalized.startsWith('UPDATE products SET published_at = NOW(3) WHERE id = ?')) {
        state.products[Number(params[0])].publishedAt = new Date()
        return [{ affectedRows: 1 }]
      }

      if (normalized.startsWith('UPDATE products SET published_at = NULL WHERE id = ?')) {
        state.products[Number(params[0])].publishedAt = null
        return [{ affectedRows: 1 }]
      }

      if (normalized.startsWith("UPDATE products SET status = 'archived', published_at = NULL WHERE id = ?")) {
        const p = state.products[Number(params[0])]
        p.status = 'archived'
        p.publishedAt = null
        return [{ affectedRows: 1 }]
      }

      // Images
      if (normalized.includes('FROM product_images WHERE product_id = ?')) {
        const rows = state.productImages
          .filter((i) => i.productId === Number(params[0]))
          .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
        return [rows]
      }
      if (normalized.includes('FROM product_images pi INNER JOIN products p')) {
        const [imageId, productId] = params
        const img = state.productImages.find((i) => i.id === Number(imageId) && i.productId === Number(productId))
        if (!img) return [[]]
        const p = state.products[img.productId]
        return [[{ ...img, sellerId: p.sellerId, productStatus: p.status }]]
      }
      if (normalized.startsWith('INSERT INTO product_images')) {
        if (failOnImageInsert) throw new Error('Simulated DB image insert failure')
        const [productId, objectKey, altText, sortOrder] = params
        const id = state.nextImageId++
        state.productImages.push({ id, productId, objectKey, altText, sortOrder, createdAt: new Date() })
        return [{ insertId: id, affectedRows: 1 }]
      }
      if (normalized.startsWith('UPDATE product_images SET sort_order = sort_order + 1')) {
        for (const img of state.productImages) {
          if (img.productId === Number(params[0])) img.sortOrder += 1
        }
        return [{ affectedRows: 1 }]
      }
      if (normalized.startsWith('DELETE FROM product_images')) {
        const [imageId, productId] = params
        const before = state.productImages.length
        state.productImages = state.productImages.filter((i) => !(i.id === Number(imageId) && i.productId === Number(productId)))
        return [{ affectedRows: before - state.productImages.length }]
      }

      // Specs
      if (normalized.includes('FROM product_specifications WHERE product_id = ?')) {
        return [state.productSpecs.filter((s) => s.productId === Number(params[0]))]
      }
      if (normalized.startsWith('INSERT INTO product_specifications')) {
        const [productId, specKey, specValue, unit, sortOrder] = params
        const id = state.nextSpecId++
        state.productSpecs.push({ id, productId, specKey, specValue, unit, sortOrder })
        return [{ insertId: id, affectedRows: 1 }]
      }
      if (normalized.startsWith('UPDATE product_specifications')) {
        const [specValue, unit, sortOrder, id] = params
        const s = state.productSpecs.find((item) => item.id === Number(id))
        if (s) Object.assign(s, { specValue, unit, sortOrder })
        return [{ affectedRows: s ? 1 : 0 }]
      }
      if (normalized.startsWith('DELETE FROM product_specifications')) {
        const [specId, productId] = params
        const before = state.productSpecs.length
        state.productSpecs = state.productSpecs.filter((s) => !(s.id === Number(specId) && s.productId === Number(productId)))
        return [{ affectedRows: before - state.productSpecs.length }]
      }

      // Subsidies
      if (normalized.includes('FROM product_subsidies ps INNER JOIN subsidy_schemes ss')) {
        return [state.productSubsidies.filter((ps) => ps.productId === Number(params[0])).map((ps) => ({
          ...ps,
          schemeName: state.subsidySchemes[ps.schemeId].name,
          schemeSlug: state.subsidySchemes[ps.schemeId].slug,
          authority: state.subsidySchemes[ps.schemeId].authority,
          amountText: state.subsidySchemes[ps.schemeId].amountText,
          officialUrl: state.subsidySchemes[ps.schemeId].officialUrl,
          schemeActive: state.subsidySchemes[ps.schemeId].active,
        }))]
      }
      if (normalized.startsWith('INSERT INTO product_subsidies')) {
        const [productId, schemeId] = params
        const existing = state.productSubsidies.find((ps) => ps.productId === productId && ps.schemeId === schemeId)
        if (existing) {
          Object.assign(existing, { reviewStatus: 'pending', reviewNote: null, reviewedBy: null, reviewedAt: null })
        } else {
          state.productSubsidies.push({
            productId,
            schemeId,
            reviewStatus: 'pending',
            reviewNote: null,
            reviewedBy: null,
            reviewedAt: null,
          })
        }
        return [{ affectedRows: 1 }]
      }

      // Notifications & audit
      if (normalized.startsWith('INSERT INTO notifications')) {
        if (failOnApproveNotif && params[1] === 'product_approved') {
          throw new Error('Simulated notification failure')
        }
        state.notifications.push({
          userId: params[0],
          type: params[1],
          title: params[2],
          body: params[3],
          entityType: params[4],
          entityId: params[5],
        })
        return [{ insertId: state.notifications.length, affectedRows: 1 }]
      }

      if (normalized.startsWith('INSERT INTO audit_logs')) {
        state.auditLogs.push({
          actorId: params[0],
          action: params[1],
          entityType: params[2],
          entityId: params[3],
          metadata: params[4],
        })
        return [{ insertId: state.auditLogs.length, affectedRows: 1 }]
      }

      return [[]]
    }

    const pool = {
      query: vi.fn((sql, params) => runSql(sql, params)),
      execute: vi.fn((sql, params) => runSql(sql, params)),
      getConnection: vi.fn(async () => ({
        beginTransaction: vi.fn(async () => {
          snapshot = structuredClone({
            products: state.products,
            productImages: state.productImages,
            productSpecs: state.productSpecs,
            productSubsidies: state.productSubsidies,
            notifications: state.notifications,
            auditLogs: state.auditLogs,
          })
        }),
        query: vi.fn((sql, params) => runSql(sql, params)),
        execute: vi.fn((sql, params) => runSql(sql, params)),
        commit: vi.fn(async () => {
          snapshot = null
        }),
        rollback: vi.fn(async () => {
          if (snapshot) {
            state.products = snapshot.products
            state.productImages = snapshot.productImages
            state.productSpecs = snapshot.productSpecs
            state.productSubsidies = snapshot.productSubsidies
            state.notifications = snapshot.notifications
            state.auditLogs = snapshot.auditLogs
            snapshot = null
          }
        }),
        release: vi.fn(),
      })),
    }

    return { pool, state }
  }

  it('enforces auth, ownership, validation, media security, inventory locks, moderation, and material-change reapproval', async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-phase10a-'))
    const storage = createPrivateStorage({ rootDir: tempRoot })
    const { pool, state } = buildStatefulEnv()
    const app = createApp({ pool, logger: quietLogger, storage })

    // 1. Authorization: unauthenticated & buyer rejected
    const unauth = await request(app).get('/api/v1/seller/products')
    expect(unauth.status).toBe(401)
    const buyerForbidden = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_BUYER)
      .send({ title: 'Test', sku: 'SKU-1', categoryId: 1, description: 'Long enough renewable description', pricePaise: 1000 })
    expect(buyerForbidden.status).toBe(403)

    // 2. Validation rejections: invalid price, negative stock, invalid category, privileged field injection
    const badPrice = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({
        title: 'Solar Panel 550W',
        sku: 'SP-550',
        categoryId: 1,
        description: 'High efficiency monocrystalline solar panel for rooftop installations.',
        pricePaise: -500,
      })
    expect(badPrice.status).toBe(422)

    const injectedField = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({
        title: 'Solar Panel 550W',
        sku: 'SP-550',
        categoryId: 1,
        description: 'High efficiency monocrystalline solar panel for rooftop installations.',
        pricePaise: 1500000,
        status: 'approved',
      })
    expect(injectedField.status).toBe(422)

    const inactiveCat = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({
        title: 'Solar Panel 550W',
        sku: 'SP-550',
        categoryId: 2,
        description: 'High efficiency monocrystalline solar panel for rooftop installations.',
        pricePaise: 1500000,
      })
    expect(inactiveCat.status).toBe(422)

    // 3. Valid draft creation + duplicate SKU rejection
    const created = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({
        title: 'AminoSolar 550W Mono PERC',
        sku: 'AM-550-MONO',
        categoryId: 1,
        brandId: 1,
        description: 'High efficiency 550W monocrystalline PERC solar module for commercial and residential rooftops.',
        pricePaise: 1450000,
        stockOnHand: 25,
        warrantyMonths: 120,
        capacityValue: 550,
        capacityUnit: 'W',
      })
    expect(created.status).toBe(201)
    const productId = created.body.data.id

    const dupSku = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({
        title: 'Another Panel',
        sku: 'AM-550-MONO',
        categoryId: 1,
        description: 'Another high efficiency solar panel description exceeding twenty chars.',
        pricePaise: 1450000,
      })
    expect(dupSku.status).toBe(409)

    // 4. Incomplete submission rejected (missing specs + image)
    const incompleteSubmit = await request(app)
      .post(`/api/v1/seller/products/${productId}/submit`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
    expect(incompleteSubmit.status).toBe(422)

    // 5. Add specification + validate media security (SVG/PDF rejected, >2MB rejected, PNG accepted)
    const specRes = await request(app)
      .post(`/api/v1/seller/products/${productId}/specifications`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({ specKey: 'Rated Power', specValue: '550', unit: 'W', sortOrder: 1 })
    expect(specRes.status).toBe(200)

    const svgUpload = await request(app)
      .post(`/api/v1/seller/products/${productId}/images`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .field('altText', 'Bad SVG')
      .attach('file', FAKE_SVG, { filename: 'bad.svg', contentType: 'image/svg+xml' })
    expect(svgUpload.status).toBe(422)

    const pdfUpload = await request(app)
      .post(`/api/v1/seller/products/${productId}/images`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .attach('file', VALID_PDF, { filename: 'doc.pdf', contentType: 'application/pdf' })
    expect(pdfUpload.status).toBe(422)

    const oversized = await request(app)
      .post(`/api/v1/seller/products/${productId}/images`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .attach('file', Buffer.alloc(2 * 1024 * 1024 + 50, 0x89), { filename: 'big.png', contentType: 'image/png' })
    expect(oversized.status).toBe(413)

    const pngUpload = await request(app)
      .post(`/api/v1/seller/products/${productId}/images`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .field('altText', 'Front view')
      .attach('file', VALID_PNG, { filename: 'panel.png', contentType: 'image/png' })
    expect(pngUpload.status).toBe(201)
    const imageId = pngUpload.body.data.images[0].id

    // Cross-seller ownership & image isolation
    const crossGet = await request(app).get(`/api/v1/seller/products/${productId}`).set('Cookie', COOKIE_SELLER_B)
    expect(crossGet.status).toBe(404)
    const crossImg = await request(app)
      .get(`/api/v1/seller/products/${productId}/images/${imageId}/content`)
      .set('Cookie', COOKIE_SELLER_B)
    expect(crossImg.status).toBe(404)

    // 6. Inventory reservation guard & stock update
    state.products[productId].reservedQty = 10
    const badStock = await request(app)
      .patch(`/api/v1/seller/products/${productId}/stock`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({ stockOnHand: 5 })
    expect(badStock.status).toBe(409)

    const badReserved = await request(app)
      .patch(`/api/v1/seller/products/${productId}/stock`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({ stockOnHand: 20, reservedQty: 0 })
    expect(badReserved.status).toBe(422)

    const okStock = await request(app)
      .patch(`/api/v1/seller/products/${productId}/stock`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({ stockOnHand: 30 })
    expect(okStock.status).toBe(200)
    expect(okStock.body.data.availableQty).toBe(20)

    // 7. Submit, duplicate submit 409, seller self-approve 403, reject with reason, resubmit, stale approve 409, concurrent approve [200, 409]
    const submitRes = await request(app)
      .post(`/api/v1/seller/products/${productId}/submit`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
    expect(submitRes.status).toBe(200)
    expect(submitRes.body.data.status).toBe('pending_review')

    const dupSubmit = await request(app)
      .post(`/api/v1/seller/products/${productId}/submit`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
    expect(dupSubmit.status).toBe(409)

    const selfApprove = await request(app)
      .post(`/api/v1/admin/products/${productId}/approve`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({})
    expect(selfApprove.status).toBe(403)

    const rejectRes = await request(app)
      .post(`/api/v1/admin/products/${productId}/reject`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_ADMIN)
      .send({ reason: 'Add cell count specification before approval.' })
    expect(rejectRes.status).toBe(200)
    expect(rejectRes.body.data.status).toBe('rejected')

    const resubmitRes = await request(app)
      .post(`/api/v1/seller/products/${productId}/submit`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
    expect(resubmitRes.status).toBe(200)

    const staleApprove = await request(app)
      .post(`/api/v1/admin/products/${productId}/approve`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_ADMIN)
      .send({ expectedUpdatedAt: '2020-01-01T00:00:00.000Z' })
    expect(staleApprove.status).toBe(409)

    const [c1, c2] = await Promise.all([
      request(app).post(`/api/v1/admin/products/${productId}/approve`).set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({}),
      request(app).post(`/api/v1/admin/products/${productId}/approve`).set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({}),
    ])
    expect([c1.status, c2.status].sort()).toEqual([200, 409])

    // 8. Publish, routine price update keeps approval/publication, material title change resets to draft & unpublishes
    const pubRes = await request(app)
      .post(`/api/v1/seller/products/${productId}/publish`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
    expect(pubRes.status).toBe(200)
    expect(pubRes.body.data.isPublished).toBe(true)

    const priceUpdate = await request(app)
      .patch(`/api/v1/seller/products/${productId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({ pricePaise: 1490000 })
    expect(priceUpdate.status).toBe(200)
    expect(priceUpdate.body.data.status).toBe('approved')
    expect(priceUpdate.body.data.isPublished).toBe(true)

    const materialUpdate = await request(app)
      .patch(`/api/v1/seller/products/${productId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({ title: 'AminoSolar 555W Mono PERC' })
    expect(materialUpdate.status).toBe(200)
    expect(materialUpdate.body.data.status).toBe('draft')
    expect(materialUpdate.body.data.isPublished).toBe(false)
    expect(materialUpdate.body.data.reapprovalRequired).toBe(true)

    // 9. Unapproved seller cannot create product in unapproved category (403)
    const unapprovedDraft = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_UNAPPROVED)
      .send({
        title: 'Unapproved Panel',
        sku: 'UNAPP-1',
        categoryId: 1,
        description: 'Unapproved seller private draft test description text.',
        pricePaise: 100000,
      })
    expect(unapprovedDraft.status).toBe(403)
  })

  it('cleans up orphan image files on DB error, rolls back approval on notification failure, and evaluates visibility/purchase eligibility', async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-phase10a-err-'))
    const storage = createPrivateStorage({ rootDir: tempRoot })
    const { pool, state } = buildStatefulEnv({ failOnImageInsert: true, failOnApproveNotif: true })
    const app = createApp({ pool, logger: quietLogger, storage })

    const created = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({
        title: 'Rollback Solar Inverter 5kW',
        sku: 'INV-5KW',
        categoryId: 1,
        description: 'Hybrid 5kW solar inverter with dual MPPT and grid export support.',
        pricePaise: 4500000,
        stockOnHand: 5,
      })
    const productId = created.body.data.id

    // Orphan file cleanup on DB insert failure
    const failedImg = await request(app)
      .post(`/api/v1/seller/products/${productId}/images`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .attach('file', VALID_PNG, { filename: 'inv.png', contentType: 'image/png' })
    expect(failedImg.status).toBe(500)
    const dirFiles = await fs.readdir(path.join(tempRoot, 'products', String(productId))).catch(() => [])
    expect(dirFiles).toHaveLength(0)

    // Rollback approval on notification failure
    state.products[productId].status = 'pending_review'
    state.productImages.push({ id: 901, productId, objectKey: 'products/x/y.png', altText: 'Inv', sortOrder: 0 })
    state.productSpecs.push({ id: 902, productId, specKey: 'Capacity', specValue: '5', unit: 'kW', sortOrder: 0 })

    const failedApprove = await request(app)
      .post(`/api/v1/admin/products/${productId}/approve`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_ADMIN)
      .send({})
    expect(failedApprove.status).toBe(500)
    expect(state.products[productId].status).toBe('pending_review')

    // Authoritative visibility & purchase eligibility rules
    const baseEligible = {
      status: 'approved',
      publishedAt: new Date(),
      sellerKycStatus: 'approved',
      sellerUserStatus: 'active',
      categoryActive: true,
      brandId: 1,
      brandActive: true,
      sellerCategoryApproved: true,
      stockOnHand: 5,
      reservedQty: 1,
      pricePaise: 4500000,
    }
    expect(evaluateProductVisibility(baseEligible).isVisible).toBe(true)
    expect(evaluateProductPurchaseEligibility(baseEligible)).toMatchObject({ isVisible: true, isPurchasable: true, availableQty: 4 })
    expect(evaluateProductVisibility({ ...baseEligible, status: 'draft' }).isVisible).toBe(false)
    expect(evaluateProductVisibility({ ...baseEligible, publishedAt: null }).isVisible).toBe(false)
    expect(evaluateProductVisibility({ ...baseEligible, sellerUserStatus: 'suspended' }).isVisible).toBe(false)
    expect(evaluateProductVisibility({ ...baseEligible, sellerKycStatus: 'draft' }).isVisible).toBe(false)
    expect(evaluateProductVisibility({ ...baseEligible, categoryActive: false }).isVisible).toBe(false)
    expect(evaluateProductPurchaseEligibility({ ...baseEligible, stockOnHand: 1, reservedQty: 1 })).toMatchObject({
      isVisible: true,
      isPurchasable: false,
      availableQty: 0,
    })
  })
})
