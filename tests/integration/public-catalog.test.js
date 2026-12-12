import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { evaluateProductPurchaseEligibility, evaluateProductVisibility } from '../../src/modules/products/product-eligibility.js'
import { createPrivateStorage } from '../../src/services/storage/private-storage.js'

const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const ORIGIN = 'http://127.0.0.1:5173'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
])

describe('Phase 10B public marketplace catalogue, visibility, search, media, subsidies, and regressions', () => {
  let tempRoot = ''

  afterEach(() => vi.clearAllMocks())

  afterAll(async () => {
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true })
    }
  })

  async function buildCatalogEnv() {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-phase10b-'))
    const storage = createPrivateStorage({ rootDir: tempRoot })
    const imgKey1 = await storage.saveProductImage({ productId: 101, buffer: VALID_PNG, ext: 'png' })
    const imgKey2 = await storage.saveProductImage({ productId: 102, buffer: VALID_PNG, ext: 'png' })
    const imgKeyHidden = await storage.saveProductImage({ productId: 103, buffer: VALID_PNG, ext: 'png' })
    const kycKey = await storage.saveKycDocument({ sellerId: 11, buffer: VALID_PNG, ext: 'png' })

    const now = new Date('2026-12-07T10:00:00.000Z')
    const state = {
      users: {
        1: { id: 1, role: 'seller', status: 'active' },
        2: { id: 2, role: 'seller', status: 'suspended' },
        3: { id: 3, role: 'seller', status: 'active' },
        9: { id: 9, role: 'admin', status: 'active' },
      },
      sellers: {
        11: { id: 11, userId: 1, storeName: 'Alpha Solar', kycStatus: 'approved', stateCode: 'MH', serviceRegion: 'Maharashtra' },
        22: { id: 22, userId: 2, storeName: 'Suspended Wind', kycStatus: 'approved', stateCode: 'KA', serviceRegion: 'Karnataka' },
        33: { id: 33, userId: 3, storeName: 'Unapproved Energy', kycStatus: 'draft', stateCode: 'GJ', serviceRegion: 'Gujarat' },
      },
      categories: {
        1: { id: 1, name: 'Solar Panels', slug: 'solar-panels', description: 'PV panels', sortOrder: 1, active: true },
        2: { id: 2, name: 'Inverters', slug: 'inverters', description: 'Inverters', sortOrder: 2, active: true },
        3: { id: 3, name: 'Inactive Cat', slug: 'inactive-cat', description: 'Off', sortOrder: 3, active: false },
      },
      brands: {
        1: { id: 1, name: 'SunPeak', slug: 'sunpeak', active: true },
        2: { id: 2, name: 'VoltGrid', slug: 'voltgrid', active: true },
        3: { id: 3, name: 'InactiveBrand', slug: 'inactive-brand', active: false },
      },
      products: [
        { id: 101, sellerId: 11, categoryId: 1, brandId: 1, sku: 'ELIG-1', slug: 'alpha-550w-panel', title: 'Alpha 550W Solar Panel', shortSummary: 'Mono PERC', description: 'High efficiency 550W panel.', pricePaise: 1450000, stockOnHand: 10, reservedQty: 2, warrantyMonths: 120, capacityValue: 550, capacityUnit: 'W', status: 'approved', reviewNote: 'INTERNAL_NOTE', publishedAt: now },
        { id: 102, sellerId: 11, categoryId: 2, brandId: 2, sku: 'ELIG-OOS', slug: 'alpha-5kw-inverter', title: 'Alpha 5kW Inverter', shortSummary: 'Hybrid MPPT', description: '5kW hybrid inverter.', pricePaise: 4500000, stockOnHand: 2, reservedQty: 2, warrantyMonths: 60, capacityValue: 5, capacityUnit: 'kW', status: 'approved', reviewNote: null, publishedAt: new Date(now.getTime() - 1000) },
        { id: 103, sellerId: 11, categoryId: 1, brandId: 1, sku: 'HID-DRAFT', slug: 'hidden-draft-panel', title: 'Hidden Draft Panel', shortSummary: 'Draft', description: 'Draft desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'draft', reviewNote: null, publishedAt: null },
        { id: 104, sellerId: 11, categoryId: 1, brandId: 1, sku: 'HID-PEND', slug: 'hidden-pending-panel', title: 'Hidden Pending Panel', shortSummary: 'Pending', description: 'Pending desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'pending_review', reviewNote: null, publishedAt: null },
        { id: 105, sellerId: 11, categoryId: 1, brandId: 1, sku: 'HID-REJ', slug: 'hidden-rejected-panel', title: 'Hidden Rejected Panel', shortSummary: 'Rejected', description: 'Rejected desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'rejected', reviewNote: 'Bad', publishedAt: null },
        { id: 106, sellerId: 11, categoryId: 1, brandId: 1, sku: 'HID-ARCH', slug: 'hidden-archived-panel', title: 'Hidden Archived Panel', shortSummary: 'Archived', description: 'Archived desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'archived', reviewNote: null, publishedAt: null },
        { id: 107, sellerId: 11, categoryId: 1, brandId: 1, sku: 'HID-UNPUB', slug: 'hidden-unpub-panel', title: 'Hidden Unpublished Panel', shortSummary: 'Unpub', description: 'Unpub desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'approved', reviewNote: null, publishedAt: null },
        { id: 108, sellerId: 33, categoryId: 1, brandId: 1, sku: 'HID-UNAPP', slug: 'hidden-unapproved-seller', title: 'Hidden Unapproved Seller', shortSummary: 'Unapp', description: 'Unapp desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'approved', reviewNote: null, publishedAt: now },
        { id: 109, sellerId: 22, categoryId: 1, brandId: 1, sku: 'HID-SUSP', slug: 'hidden-suspended-seller', title: 'Hidden Suspended Seller', shortSummary: 'Susp', description: 'Susp desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'approved', reviewNote: null, publishedAt: now },
        { id: 110, sellerId: 11, categoryId: 3, brandId: 1, sku: 'HID-CAT', slug: 'hidden-inactive-cat', title: 'Hidden Inactive Category', shortSummary: 'Cat', description: 'Cat desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'approved', reviewNote: null, publishedAt: now },
        { id: 111, sellerId: 11, categoryId: 1, brandId: 3, sku: 'HID-BRAND', slug: 'hidden-inactive-brand', title: 'Hidden Inactive Brand', shortSummary: 'Brand', description: 'Brand desc.', pricePaise: 1000000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: 400, capacityUnit: 'W', status: 'approved', reviewNote: null, publishedAt: now },
      ],
      images: [
        { id: 201, productId: 101, objectKey: imgKey1, altText: 'Alpha 550W Front', sortOrder: 0 },
        { id: 202, productId: 102, objectKey: imgKey2, altText: 'Alpha 5kW Inverter', sortOrder: 0 },
        { id: 203, productId: 103, objectKey: imgKeyHidden, altText: 'Hidden Draft Image', sortOrder: 0 },
      ],
      specs: [
        { id: 301, productId: 101, specKey: 'Rated Power', specValue: '550', unit: 'W', sortOrder: 1 },
        { id: 302, productId: 102, specKey: 'Topology', specValue: 'Hybrid MPPT', unit: null, sortOrder: 1 },
      ],
      subsidySchemes: [
        { id: 1, name: 'PM Surya Ghar', slug: 'pm-surya-ghar', authority: 'MNRE', summary: 'National rooftop solar', eligibility: 'Residential grid-tied', amountText: 'Up to INR 78,000', officialUrl: 'https://pmsuryaghar.gov.in', lastVerifiedAt: now, active: true },
        { id: 2, name: 'Inactive Scheme', slug: 'inactive-scheme', authority: 'MNRE', summary: 'Old', eligibility: 'Old', amountText: 'Old', officialUrl: 'https://example.gov.in', lastVerifiedAt: now, active: false },
      ],
      subsidyStates: [{ schemeId: 1, stateCode: 'MH' }, { schemeId: 1, stateCode: 'KA' }],
      productSubsidies: [
        { productId: 101, schemeId: 1, reviewStatus: 'approved' },
        { productId: 101, schemeId: 2, reviewStatus: 'approved' },
        { productId: 102, schemeId: 1, reviewStatus: 'pending' },
      ],
    }

    function isEligible(p) {
      const s = state.sellers[p.sellerId]
      const u = state.users[s.userId]
      const c = state.categories[p.categoryId]
      const b = p.brandId ? state.brands[p.brandId] : null
      return (
        p.status === 'approved' &&
        p.publishedAt !== null &&
        s.kycStatus === 'approved' &&
        u.status === 'active' &&
        c.active &&
        (!b || b.active)
      )
    }

    function filterEligible(sql, params) {
      let list = state.products.filter(isEligible)
      let idx = 0
      if (sql.includes('p.title LIKE ?')) {
        const needle = String(params[0]).replace(/%/g, '').replace(/\\/g, '').toLowerCase()
        idx += 7
        list = list.filter((p) => {
          const c = state.categories[p.categoryId]
          const b = p.brandId ? state.brands[p.brandId] : null
          const pSpecs = state.specs.filter((sp) => sp.productId === p.id)
          return (
            p.title.toLowerCase().includes(needle) ||
            (p.shortSummary || '').toLowerCase().includes(needle) ||
            p.description.toLowerCase().includes(needle) ||
            c.name.toLowerCase().includes(needle) ||
            (b?.name || '').toLowerCase().includes(needle) ||
            pSpecs.some((sp) => sp.specKey.toLowerCase().includes(needle) || sp.specValue.toLowerCase().includes(needle))
          )
        })
      }
      if (sql.includes('c.slug = ?')) list = list.filter((p) => state.categories[p.categoryId].slug === params[idx++])
      if (sql.includes('b.slug = ?')) list = list.filter((p) => (p.brandId ? state.brands[p.brandId].slug : '') === params[idx++])
      if (sql.includes('p.price_paise >= ?')) list = list.filter((p) => p.pricePaise >= params[idx++])
      if (sql.includes('p.price_paise <= ?')) list = list.filter((p) => p.pricePaise <= params[idx++])
      if (sql.includes('p.capacity_unit = ?')) {
        const unit = params[idx++]
        list = list.filter((p) => p.capacityUnit === unit)
        if (sql.includes('p.capacity_value >= ?')) list = list.filter((p) => p.capacityValue >= params[idx++])
        if (sql.includes('p.capacity_value <= ?')) list = list.filter((p) => p.capacityValue <= params[idx++])
      }
      if (sql.includes('> 0')) list = list.filter((p) => p.stockOnHand - p.reservedQty > 0)
      if (sql.includes('<= 0')) list = list.filter((p) => p.stockOnHand - p.reservedQty <= 0)
      if (sql.includes("ps2.review_status = 'approved'")) {
        list = list.filter((p) => state.productSubsidies.some((ps) => ps.productId === p.id && ps.reviewStatus === 'approved' && state.subsidySchemes.find((ss) => ss.id === ps.schemeId)?.active))
      }
      if (sql.includes('sp.state_code = ?')) list = list.filter((p) => state.sellers[p.sellerId].stateCode === params[idx++])
      return { list, restParams: params.slice(idx) }
    }

    const pool = {
      query: vi.fn(async (sql, params = []) => {
        const norm = sql.replace(/\s+/g, ' ').trim()
        if (norm.includes('FROM categories c LEFT JOIN products p')) {
          return [Object.values(state.categories).filter((c) => c.active).map((c) => ({
            ...c,
            eligibleProductCount: state.products.filter((p) => p.categoryId === c.id && isEligible(p)).length,
          }))]
        }
        if (norm.includes('FROM brands b LEFT JOIN products p')) {
          return [Object.values(state.brands).filter((b) => b.active).map((b) => ({
            ...b,
            eligibleProductCount: state.products.filter((p) => p.brandId === b.id && isEligible(p)).length,
          }))]
        }
        if (norm.startsWith('SELECT COUNT(*) AS total FROM products p')) {
          const { list } = filterEligible(norm, params)
          return [[{ total: list.length }]]
        }
        if (norm.includes('FROM products p') && norm.includes('ORDER BY') && norm.includes('LIMIT ? OFFSET ?')) {
          const { list, restParams } = filterEligible(norm, params)
          const limit = restParams[restParams.length - 2]
          const offset = restParams[restParams.length - 1]
          const sorted = [...list]
          if (norm.includes('p.price_paise ASC')) sorted.sort((a, b) => a.pricePaise - b.pricePaise || b.id - a.id)
          else if (norm.includes('p.price_paise DESC')) sorted.sort((a, b) => b.pricePaise - a.pricePaise || b.id - a.id)
          else sorted.sort((a, b) => b.publishedAt - a.publishedAt || b.id - a.id)
          return [sorted.slice(offset, offset + limit).map((p) => ({
            ...p,
            categoryName: state.categories[p.categoryId].name,
            categorySlug: state.categories[p.categoryId].slug,
            brandName: p.brandId ? state.brands[p.brandId].name : null,
            brandSlug: p.brandId ? state.brands[p.brandId].slug : null,
            storeName: state.sellers[p.sellerId].storeName,
            sellerStateCode: state.sellers[p.sellerId].stateCode,
          }))]
        }
        if (norm.includes('FROM products p') && norm.includes('AND p.slug = ?')) {
          const p = state.products.find((x) => x.slug === params[0] && isEligible(x))
          if (!p) return [[]]
          return [[{
            ...p,
            categoryName: state.categories[p.categoryId].name,
            categorySlug: state.categories[p.categoryId].slug,
            brandName: p.brandId ? state.brands[p.brandId].name : null,
            brandSlug: p.brandId ? state.brands[p.brandId].slug : null,
            storeName: state.sellers[p.sellerId].storeName,
            sellerStateCode: state.sellers[p.sellerId].stateCode,
            sellerServiceRegion: state.sellers[p.sellerId].serviceRegion,
          }]]
        }
        if (norm.includes('FROM products p') && norm.includes('AND p.category_id = ? AND p.id <> ?')) {
          const [catId, pid] = params
          return [state.products.filter((x) => isEligible(x) && x.categoryId === catId && x.id !== pid).map((p) => ({
            ...p,
            categoryName: state.categories[p.categoryId].name,
            categorySlug: state.categories[p.categoryId].slug,
            brandName: p.brandId ? state.brands[p.brandId].name : null,
            brandSlug: p.brandId ? state.brands[p.brandId].slug : null,
            storeName: state.sellers[p.sellerId].storeName,
            sellerStateCode: state.sellers[p.sellerId].stateCode,
          }))]
        }
        if (norm.includes('FROM product_images WHERE product_id IN (?)')) {
          return [state.images.filter((i) => params[0].includes(i.productId))]
        }
        if (norm.includes('FROM product_images WHERE product_id = ?')) {
          return [state.images.filter((i) => i.productId === params[0])]
        }
        if (norm.includes('FROM product_images pi INNER JOIN products p')) {
          const [slug, imageId] = params
          const p = state.products.find((x) => x.slug === slug && isEligible(x))
          if (!p) return [[]]
          const img = state.images.find((i) => i.id === Number(imageId) && i.productId === p.id)
          return [img ? [{ id: img.id, objectKey: img.objectKey }] : []]
        }
        if (norm.includes('FROM product_specifications WHERE product_id IN (?)')) {
          return [state.specs.filter((s) => params[0].includes(s.productId))]
        }
        if (norm.includes('FROM product_specifications WHERE product_id = ?')) {
          return [state.specs.filter((s) => s.productId === params[0])]
        }
        if (norm.includes('SELECT DISTINCT ps.product_id AS productId')) {
          return [state.productSubsidies.filter((ps) => params[0].includes(ps.productId) && ps.reviewStatus === 'approved' && state.subsidySchemes.find((ss) => ss.id === ps.schemeId)?.active)]
        }
        if (norm.includes('FROM product_subsidies ps INNER JOIN subsidy_schemes ss')) {
          return [state.productSubsidies
            .filter((ps) => ps.productId === params[0] && ps.reviewStatus === 'approved')
            .map((ps) => state.subsidySchemes.find((ss) => ss.id === ps.schemeId && ss.active))
            .filter(Boolean)]
        }
        if (norm.includes('FROM subsidy_schemes WHERE active = TRUE')) {
          return [state.subsidySchemes.filter((s) => s.active)]
        }
        if (norm.includes('FROM subsidy_states WHERE scheme_id IN (?)')) {
          return [state.subsidyStates.filter((s) => params[0].includes(s.schemeId))]
        }
        return [[]]
      }),
      execute: vi.fn(async () => [{ affectedRows: 1 }]),
      getConnection: vi.fn(),
    }

    return { app: createApp({ pool, logger: quietLogger, storage }), state, kycKey }
  }

  it('returns only publicly eligible products and excludes all hidden/ineligible variants', async () => {
    const { app } = await buildCatalogEnv()
    const res = await request(app).get('/api/v1/catalog/products')
    expect(res.status).toBe(200)
    expect(res.body.data.pagination.total).toBe(2)
    const slugs = res.body.data.items.map((i) => i.slug)
    expect(slugs).toEqual(['alpha-550w-panel', 'alpha-5kw-inverter'])
    expect(res.body.data.items[0].reviewNote).toBeUndefined()
    expect(res.body.data.items[0].objectKey).toBeUndefined()
  })

  it('separates public visibility from purchase eligibility for out-of-stock products', async () => {
    const { app } = await buildCatalogEnv()
    const res = await request(app).get('/api/v1/catalog/products/alpha-5kw-inverter')
    expect(res.status).toBe(200)
    expect(res.body.data.isVisible).toBe(true)
    expect(res.body.data.isPurchasable).toBe(false)
    expect(res.body.data.availableQty).toBe(0)

    const unitCheck = evaluateProductPurchaseEligibility({
      status: 'approved',
      publishedAt: new Date(),
      sellerKycStatus: 'approved',
      sellerUserStatus: 'active',
      categoryActive: true,
      brandId: 1,
      brandActive: true,
      sellerCategoryApproved: true,
      stockOnHand: 2,
      reservedQty: 2,
      pricePaise: 4500000,
    })
    expect(unitCheck.isVisible).toBe(true)
    expect(unitCheck.isPurchasable).toBe(false)
    expect(evaluateProductVisibility({ status: 'approved', publishedAt: new Date(), sellerKycStatus: 'approved', sellerUserStatus: 'suspended', categoryActive: true }).isVisible).toBe(false)
  })

  it('supports search, category/brand/price filters, sorting, pagination, and rejects invalid/SQLi inputs', async () => {
    const { app } = await buildCatalogEnv()

    const search = await request(app).get('/api/v1/catalog/products?q=550W')
    expect(search.status).toBe(200)
    expect(search.body.data.items.map((i) => i.slug)).toEqual(['alpha-550w-panel'])

    const hiddenSearch = await request(app).get('/api/v1/catalog/products?q=Hidden')
    expect(hiddenSearch.status).toBe(200)
    expect(hiddenSearch.body.data.items).toHaveLength(0)

    const sqli = await request(app).get("/api/v1/catalog/products?q=' OR 1=1 --")
    expect(sqli.status).toBe(200)
    expect(sqli.body.data.items).toHaveLength(0)

    const priceSort = await request(app).get('/api/v1/catalog/products?sort=price_desc')
    expect(priceSort.status).toBe(200)
    expect(priceSort.body.data.items.map((i) => i.slug)).toEqual(['alpha-5kw-inverter', 'alpha-550w-panel'])

    const page1 = await request(app).get('/api/v1/catalog/products?page=1&pageSize=1')
    const page2 = await request(app).get('/api/v1/catalog/products?page=2&pageSize=1')
    expect(page1.body.data.items[0].id).not.toBe(page2.body.data.items[0].id)

    const badRange = await request(app).get('/api/v1/catalog/products?minPricePaise=5000&maxPricePaise=1000')
    expect(badRange.status).toBe(422)

    const badCap = await request(app).get('/api/v1/catalog/products?minCapacity=100')
    expect(badCap.status).toBe(422)
  })

  it('returns 404 for hidden product details/images and serves eligible images with no-store + nosniff', async () => {
    const { app, kycKey } = await buildCatalogEnv()

    for (const hiddenSlug of [
      'hidden-draft-panel',
      'hidden-pending-panel',
      'hidden-rejected-panel',
      'hidden-archived-panel',
      'hidden-unpub-panel',
      'hidden-unapproved-seller',
      'hidden-suspended-seller',
      'hidden-inactive-cat',
      'hidden-inactive-brand',
    ]) {
      const r = await request(app).get(`/api/v1/catalog/products/${hiddenSlug}`)
      expect(r.status).toBe(404)
    }

    const okImg = await request(app).get('/api/v1/catalog/products/alpha-550w-panel/images/201/content')
    expect(okImg.status).toBe(200)
    expect(okImg.headers['cache-control']).toBe('no-store')
    expect(okImg.headers['x-content-type-options']).toBe('nosniff')
    expect(okImg.headers['content-type']).toBe('image/png')

    const crossProductImg = await request(app).get('/api/v1/catalog/products/alpha-550w-panel/images/202/content')
    expect(crossProductImg.status).toBe(404)

    const hiddenImg = await request(app).get('/api/v1/catalog/products/hidden-draft-panel/images/203/content')
    expect(hiddenImg.status).toBe(404)

    const kycAccess = await request(app).get(`/private-uploads/${kycKey}`)
    expect(kycAccess.status).toBe(404)
  })

  it('exposes only approved active subsidies and immediately hides suspended seller products', async () => {
    const { app, state } = await buildCatalogEnv()

    const detail = await request(app).get('/api/v1/catalog/products/alpha-550w-panel')
    expect(detail.status).toBe(200)
    expect(detail.body.data.approvedSubsidies.map((s) => s.slug)).toEqual(['pm-surya-ghar'])
    expect(detail.body.data.subsidyDisclaimer).toMatch(/does not guarantee/i)

    const oosDetail = await request(app).get('/api/v1/catalog/products/alpha-5kw-inverter')
    expect(oosDetail.status).toBe(200)
    expect(oosDetail.body.data.approvedSubsidies).toHaveLength(0)

    const subs = await request(app).get('/api/v1/catalog/subsidies')
    expect(subs.status).toBe(200)
    expect(subs.body.data.items.map((s) => s.slug)).toEqual(['pm-surya-ghar'])

    // Seller suspension immediately removes public visibility
    state.users[1].status = 'suspended'
    const afterSuspendList = await request(app).get('/api/v1/catalog/products')
    expect(afterSuspendList.body.data.pagination.total).toBe(0)
    const afterSuspendDetail = await request(app).get('/api/v1/catalog/products/alpha-550w-panel')
    expect(afterSuspendDetail.status).toBe(404)
  })

  it('enforces Phase 10A regression: admin unpublish resets status to rejected so seller cannot trivially republish', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-p10a-reg-'))
    const storage = createPrivateStorage({ rootDir: tempDir })
    const product = { id: 10, sellerId: 11, categoryId: 1, brandId: null, sku: 'R-1', slug: 'r-1', title: 'Panel', shortSummary: null, description: 'Long enough description text.', pricePaise: 100000, stockOnHand: 5, reservedQty: 0, warrantyMonths: 12, capacityValue: null, capacityUnit: null, status: 'approved', reviewNote: null, reviewedBy: 9, reviewedAt: new Date(), publishedAt: new Date(), createdAt: new Date(), updatedAt: new Date() }
    const pool = {
      query: vi.fn(async (sql, params) => {
        const n = sql.replace(/\s+/g, ' ').trim()
        if (n.includes('FROM sessions s INNER JOIN users u')) {
          const cryptoMod = await import('node:crypto')
          const h = cryptoMod.createHash('sha256').update('d'.repeat(64)).digest('hex')
          if (params[0] === h) return [[{ sessionId: 's9', expiresAt: new Date(Date.now() + 3600_000), userId: 9, email: 'a@b.c', fullName: 'Admin', role: 'admin', userStatus: 'active', sellerProfileId: null }]]
        }
        if (n.includes('FROM products p INNER JOIN categories c')) {
          return [[{ ...product, categoryName: 'Solar Panels', categoryActive: true, brandName: null, brandActive: true, sellerUserId: 1, storeName: 'Alpha', businessName: 'Alpha', sellerKycStatus: 'approved', sellerStateCode: 'MH', sellerUserStatus: 'active', sellerEmail: 's@a.c', sellerOwnerName: 'S' }]]
        }
        return [[]]
      }),
      execute: vi.fn(async (sql) => {
        if (sql.includes("status = 'rejected'")) {
          product.status = 'rejected'
          product.publishedAt = null
        }
        return [{ affectedRows: 1 }]
      }),
      getConnection: vi.fn(async () => ({
        beginTransaction: vi.fn(),
        query: (...a) => pool.query(...a),
        execute: (...a) => pool.execute(...a),
        commit: vi.fn(),
        rollback: vi.fn(),
        release: vi.fn(),
      })),
    }
    const app = createApp({ pool, logger: quietLogger, storage })
    const res = await request(app)
      .post('/api/v1/admin/products/10/unpublish')
      .set('Origin', ORIGIN)
      .set('Cookie', `aminoweb_sid=${'d'.repeat(64)}`)
      .send({ reason: 'Incorrect wattage claim on spec sheet.' })
    expect(res.status).toBe(200)
    expect(product.status).toBe('rejected')
    expect(product.publishedAt).toBeNull()
    await fs.rm(tempDir, { recursive: true, force: true })
  })
})
