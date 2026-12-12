import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'

const ORIGIN = 'http://127.0.0.1:5173'
const COOKIE_SELLER_A = `aminoweb_sid=${'a'.repeat(64)}`
const COOKIE_SELLER_B = `aminoweb_sid=${'b'.repeat(64)}`
const COOKIE_ADMIN = `aminoweb_sid=${'d'.repeat(64)}`
const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

describe('Phase 10C seller category requests, KYC revision, approval, enforcement, and revocation', () => {
  afterEach(() => vi.clearAllMocks())

  function buildEnv() {
    const state = {
      users: {
        1: { id: 1, email: 'sellera@example.com', fullName: 'Seller A', role: 'seller', status: 'active' },
        2: { id: 2, email: 'sellerb@example.com', fullName: 'Seller B', role: 'seller', status: 'active' },
        9: { id: 9, email: 'admin@aminoweb.local', fullName: 'Admin', role: 'admin', status: 'active' },
      },
      sellers: {
        11: {
          id: 11,
          userId: 1,
          storeName: 'Alpha Solar',
          storeSlug: 'alpha-solar',
          businessName: 'Alpha Solar Pvt Ltd',
          businessType: 'private_limited',
          stateCode: 'MH',
          serviceRegion: 'Pune',
          supportEmail: 'ops@alpha.in',
          supportPhone: '+91 9876543210',
          kycStatus: 'draft',
          kycSubmissionVersion: 0,
          reviewNote: null,
        },
        22: {
          id: 22,
          userId: 2,
          storeName: 'Beta Wind',
          storeSlug: 'beta-wind',
          businessName: 'Beta Wind LLP',
          businessType: 'llp',
          stateCode: 'KA',
          serviceRegion: 'Bengaluru',
          supportEmail: 'ops@beta.in',
          supportPhone: '+91 9876543211',
          kycStatus: 'approved',
          kycSubmissionVersion: 1,
          reviewNote: null,
        },
      },
      docs: ['gst_certificate', 'pan_card', 'cancelled_cheque', 'address_proof'].map((docType, i) => ({
        id: 100 + i,
        sellerId: 11,
        docType,
        originalFilename: `${docType}.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: 120,
        status: 'pending',
      })),
      categories: {
        1: { id: 1, name: 'Solar Panels', slug: 'solar-panels', description: 'PV', sortOrder: 1, active: true },
        2: { id: 2, name: 'Inverters', slug: 'inverters', description: 'Inv', sortOrder: 2, active: true },
        3: { id: 3, name: 'Batteries', slug: 'batteries', description: 'Bat', sortOrder: 3, active: true },
        4: { id: 4, name: 'Old Cat', slug: 'old-cat', description: 'Old', sortOrder: 4, active: false },
      },
      sellerCategories: [],
      categoryRequests: [],
      products: [
        {
          id: 501,
          sellerId: 11,
          categoryId: 1,
          slug: 'alpha-550w',
          title: 'Alpha 550W',
          pricePaise: 1450000,
          stockOnHand: 5,
          reservedQty: 0,
          status: 'approved',
          publishedAt: new Date(),
        },
      ],
      notifications: [],
      auditLogs: [],
      nextReqId: 1,
      nextPermId: 1,
      nextProdId: 600,
    }

    let txLock = Promise.resolve()
    let snapshot = null

    async function runSql(sql, params = []) {
      const n = sql.replace(/\s+/g, ' ').trim()

      if (n.includes('FROM sessions s INNER JOIN users u ON u.id = s.user_id')) {
        const cryptoMod = await import('node:crypto')
        const map = { a: state.users[1], b: state.users[2], d: state.users[9] }
        for (const [ch, u] of Object.entries(map)) {
          const h = cryptoMod.createHash('sha256').update(ch.repeat(64)).digest('hex')
          if (h === params[0]) {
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
        }
        return [[]]
      }
      if (n.startsWith('UPDATE sessions SET last_seen_at')) return [{ affectedRows: 1 }]

      // Seller profile lookups
      if (n.includes('FROM seller_profiles sp INNER JOIN users u ON u.id = sp.user_id WHERE sp.user_id = ?')) {
        const sp = Object.values(state.sellers).find((s) => s.userId === Number(params[0]))
        return [sp ? [{ ...sp, userStatus: state.users[sp.userId].status, email: state.users[sp.userId].email }] : []]
      }
      if (n.includes('FROM seller_profiles sp INNER JOIN users u ON u.id = sp.user_id WHERE sp.id = ?')) {
        const sp = state.sellers[Number(params[0])]
        return [sp ? [{ ...sp, userStatus: state.users[sp.userId].status, email: state.users[sp.userId].email }] : []]
      }
      if (n.includes('FROM seller_profiles WHERE id = ?')) {
        const sp = state.sellers[Number(params[0])]
        return [sp ? [sp] : []]
      }
      if (n.includes('SELECT sp.id, sp.user_id AS sellerUserId')) {
        const sp = state.sellers[Number(params[0])]
        return [sp ? [{ id: sp.id, sellerUserId: sp.userId, storeName: sp.storeName }] : []]
      }

      // Docs
      if (n.includes('FROM seller_documents')) {
        return [state.docs.filter((d) => d.sellerId === Number(params[0]))]
      }
      if (n.startsWith('UPDATE seller_documents')) return [{ affectedRows: 1 }]

      // Categories
      if (n.startsWith('SELECT id, active FROM categories WHERE id IN')) {
        const ids = Array.isArray(params[0]) ? params[0].map(Number) : [Number(params[0])]
        return [ids.map((id) => state.categories[id]).filter(Boolean)]
      }
      if (n.startsWith('SELECT id, name, active FROM categories WHERE id = ?') || n.startsWith('SELECT id, active FROM categories WHERE id = ?')) {
        const c = state.categories[Number(params[0])]
        return [c ? [c] : []]
      }
      if (n.includes('FROM categories WHERE active = TRUE')) {
        return [Object.values(state.categories).filter((c) => c.active)]
      }

      // Seller profile updates
      if (n.includes('UPDATE seller_profiles SET kyc_status = \'submitted\'')) {
        const sp = state.sellers[Number(params[1])]
        sp.kycStatus = 'submitted'
        sp.kycSubmissionVersion = Number(params[0])
        return [{ affectedRows: 1 }]
      }
      if (n.includes('UPDATE seller_profiles SET kyc_status = ?')) {
        const sp = state.sellers[Number(params[3])]
        sp.kycStatus = params[0]
        sp.reviewNote = params[1]
        return [{ affectedRows: 1 }]
      }

      // Category requests
      if (n.includes('UPDATE seller_category_requests SET status = \'superseded\'')) {
        for (const r of state.categoryRequests) {
          if (r.sellerId === Number(params[0]) && r.requestType === 'initial' && ['pending', 'rejected'].includes(r.status)) {
            r.status = 'superseded'
          }
        }
        return [{ affectedRows: 1 }]
      }
      if (n.startsWith('INSERT INTO seller_category_requests (seller_id, category_id, request_type, status, kyc_submission_version')) {
        const [sellerId, categoryId, kycSubmissionVersion] = params
        const id = state.nextReqId++
        state.categoryRequests.push({
          id,
          sellerId: Number(sellerId),
          categoryId: Number(categoryId),
          requestType: 'initial',
          status: 'pending',
          kycSubmissionVersion: Number(kycSubmissionVersion),
          requestReason: null,
          reviewNote: null,
          submittedAt: new Date(),
        })
        return [{ insertId: id, affectedRows: 1 }]
      }
      if (n.startsWith('INSERT INTO seller_category_requests (seller_id, category_id, request_type, status, request_reason')) {
        const [sellerId, categoryId, reason] = params
        const dup = state.categoryRequests.find((r) => r.sellerId === Number(sellerId) && r.categoryId === Number(categoryId) && r.status === 'pending')
        if (dup) {
          const e = new Error('Duplicate pending')
          e.code = 'ER_DUP_ENTRY'
          throw e
        }
        const id = state.nextReqId++
        state.categoryRequests.push({
          id,
          sellerId: Number(sellerId),
          categoryId: Number(categoryId),
          requestType: 'additional',
          status: 'pending',
          kycSubmissionVersion: null,
          requestReason: reason,
          reviewNote: null,
          submittedAt: new Date(),
        })
        return [{ insertId: id, affectedRows: 1 }]
      }
      if (n.includes('FROM seller_category_requests') && n.includes('status = \'pending\' LIMIT 1 FOR UPDATE')) {
        const [sellerId, categoryId] = params
        const r = state.categoryRequests.find((x) => x.sellerId === Number(sellerId) && x.categoryId === Number(categoryId) && x.status === 'pending')
        return [r ? [r] : []]
      }
      if (n.includes('FROM seller_category_requests scr INNER JOIN categories c ON c.id = scr.category_id WHERE scr.seller_id = ? AND scr.request_type = \'initial\'')) {
        const [sellerId, ver] = params
        return [state.categoryRequests
          .filter((r) => r.sellerId === Number(sellerId) && r.requestType === 'initial' && r.status === 'pending' && r.kycSubmissionVersion === Number(ver))
          .map((r) => ({ ...r, categoryActive: state.categories[r.categoryId].active }))]
      }
      if (n.includes('FROM seller_category_requests scr INNER JOIN') && n.includes('WHERE scr.id = ?')) {
        const r = state.categoryRequests.find((x) => x.id === Number(params[0]))
        if (!r) return [[]]
        const sp = state.sellers[r.sellerId]
        const u = state.users[sp.userId]
        const c = state.categories[r.categoryId]
        return [[{ ...r, sellerUserId: sp.userId, sellerKycStatus: sp.kycStatus, storeName: sp.storeName, sellerUserStatus: u.status, sellerEmail: u.email, categoryName: c.name, categorySlug: c.slug, categoryActive: c.active }]]
      }
      if (n.includes('FROM seller_category_requests scr INNER JOIN categories c ON c.id = scr.category_id WHERE scr.seller_id = ?')) {
        return [state.categoryRequests
          .filter((r) => r.sellerId === Number(params[0]))
          .map((r) => ({ ...r, categoryName: state.categories[r.categoryId].name, categorySlug: state.categories[r.categoryId].slug, categoryActive: state.categories[r.categoryId].active }))]
      }
      if (n.includes('UPDATE seller_category_requests SET status =')) {
        if (n.includes('WHERE seller_id = ?')) {
          for (const r of state.categoryRequests) {
            if (r.sellerId === Number(params[2]) && r.status === 'pending' && r.kycSubmissionVersion === Number(params[3])) {
              r.status = 'rejected'
              r.reviewNote = params[0]
            }
          }
          return [{ affectedRows: 1 }]
        }
        const r = state.categoryRequests.find((x) => x.id === Number(params[2]))
        if (r) {
          r.status = n.includes("status = 'approved'") ? 'approved' : 'rejected'
          r.reviewNote = params[0]
        }
        return [{ affectedRows: 1 }]
      }

      // Seller category permissions
      if (n.includes('SELECT id, status FROM seller_categories WHERE seller_id = ? AND category_id = ?')) {
        const p = state.sellerCategories.find((x) => x.sellerId === Number(params[0]) && x.categoryId === Number(params[1]))
        return [p ? [p] : []]
      }
      if (n.includes('SELECT sc.id, sc.status, c.name AS categoryName FROM seller_categories sc')) {
        const p = state.sellerCategories.find((x) => x.sellerId === Number(params[0]) && x.categoryId === Number(params[1]))
        return [p ? [{ ...p, categoryName: state.categories[p.categoryId].name }] : []]
      }
      if (n.includes('FROM seller_categories sc INNER JOIN categories c ON c.id = sc.category_id WHERE sc.seller_id = ? AND sc.category_id = ?')) {
        const p = state.sellerCategories.find((x) => x.sellerId === Number(params[0]) && x.categoryId === Number(params[1]) && x.status === 'approved' && state.categories[x.categoryId].active)
        return [p ? [{ id: p.id }] : []]
      }
      if (n.includes('FROM seller_categories sc INNER JOIN categories c ON c.id = sc.category_id WHERE sc.seller_id = ? AND sc.status = \'approved\'')) {
        return [state.sellerCategories
          .filter((x) => x.sellerId === Number(params[0]) && x.status === 'approved' && state.categories[x.categoryId].active)
          .map((x) => ({ ...state.categories[x.categoryId], approvedAt: x.approvedAt }))]
      }
      if (n.includes('FROM seller_categories sc INNER JOIN categories c ON c.id = sc.category_id WHERE sc.seller_id = ?')) {
        return [state.sellerCategories
          .filter((x) => x.sellerId === Number(params[0]))
          .map((x) => ({ ...x, categoryName: state.categories[x.categoryId].name, categorySlug: state.categories[x.categoryId].slug, categoryActive: state.categories[x.categoryId].active }))]
      }
      if (n.startsWith('INSERT INTO seller_categories')) {
        const [sellerId, categoryId, approvedBy] = params
        const existing = state.sellerCategories.find((x) => x.sellerId === Number(sellerId) && x.categoryId === Number(categoryId))
        if (existing) {
          Object.assign(existing, { status: 'approved', approvedBy, approvedAt: new Date(), revokedBy: null, revokedAt: null, revocationReason: null })
        } else {
          state.sellerCategories.push({ id: state.nextPermId++, sellerId: Number(sellerId), categoryId: Number(categoryId), status: 'approved', approvedBy, approvedAt: new Date() })
        }
        return [{ affectedRows: 1 }]
      }
      if (n.startsWith('UPDATE seller_categories SET status = \'revoked\'')) {
        const p = state.sellerCategories.find((x) => x.id === Number(params[2]))
        if (p) {
          p.status = 'revoked'
          p.revokedBy = params[0]
          p.revokedAt = new Date()
          p.revocationReason = params[1]
        }
        return [{ affectedRows: 1 }]
      }

      // Products
      if (n.includes('SELECT id FROM products WHERE seller_id = ? AND category_id = ? AND published_at IS NOT NULL FOR UPDATE')) {
        return [state.products.filter((p) => p.sellerId === Number(params[0]) && p.categoryId === Number(params[1]) && p.publishedAt !== null)]
      }
      if (n.startsWith('UPDATE products SET published_at = NULL WHERE seller_id = ? AND category_id = ?')) {
        for (const p of state.products) {
          if (p.sellerId === Number(params[0]) && p.categoryId === Number(params[1])) p.publishedAt = null
        }
        return [{ affectedRows: 1 }]
      }

      if (n.startsWith('INSERT INTO notifications')) {
        state.notifications.push({ userId: params[0], type: params[1], title: params[2], body: params[3] })
        return [{ insertId: state.notifications.length }]
      }
      if (n.startsWith('INSERT INTO audit_logs')) {
        state.auditLogs.push({ actorId: params[0], action: params[1], entityType: params[2], entityId: params[3] })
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
            snapshot = structuredClone({
              sellers: state.sellers,
              sellerCategories: state.sellerCategories,
              categoryRequests: state.categoryRequests,
              products: state.products,
              notifications: state.notifications,
              auditLogs: state.auditLogs,
            })
          }),
          query: vi.fn((sql, params) => runSql(sql, params)),
          execute: vi.fn((sql, params) => runSql(sql, params)),
          commit: vi.fn(async () => { snapshot = null }),
          rollback: vi.fn(async () => {
            if (snapshot) {
              state.sellers = snapshot.sellers
              state.sellerCategories = snapshot.sellerCategories
              state.categoryRequests = snapshot.categoryRequests
              state.products = snapshot.products
              state.notifications = snapshot.notifications
              state.auditLogs = snapshot.auditLogs
              snapshot = null
            }
          }),
          release: vi.fn(() => release()),
        }
      }),
    }

    return { app: createApp({ pool, logger: quietLogger }), state }
  }

  it('requires valid active unique categories on KYC submit, supports resubmission superseding, and enforces partial approval + stale version checks', async () => {
    const { app, state } = buildEnv()

    // Missing, duplicate, inactive category rejected
    expect((await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ categoryIds: [] })).status).toBe(422)
    expect((await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ categoryIds: [1, 1] })).status).toBe(422)
    expect((await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ categoryIds: [4] })).status).toBe(422)

    // Submit v1 with Solar Panels (1) and Batteries (3)
    const sub1 = await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ categoryIds: [1, 3] })
    expect(sub1.status).toBe(200)
    expect(sub1.body.data.kycSubmissionVersion).toBe(1)

    // Admin requests info -> Seller A resubmits v2 with [1, 3] -> v1 requests become superseded
    await request(app).post('/api/v1/admin/sellers/11/request-info').set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({ reason: 'Clarify address details.' }).expect(200)
    const sub2 = await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ categoryIds: [1, 3] })
    expect(sub2.status).toBe(200)
    expect(sub2.body.data.kycSubmissionVersion).toBe(2)
    expect(state.categoryRequests.filter((r) => r.status === 'superseded')).toHaveLength(2)

    // Stale expectedSubmissionVersion (1 instead of 2) rejected 409
    const stale = await request(app)
      .post('/api/v1/admin/sellers/11/approve')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_ADMIN)
      .send({
        expectedSubmissionVersion: 1,
        categoryDecisions: [
          { categoryId: 1, decision: 'approved' },
          { categoryId: 3, decision: 'approved' },
        ],
      })
    expect(stale.status).toBe(409)

    // Approving KYC with all categories rejected -> 422
    const noneApproved = await request(app)
      .post('/api/v1/admin/sellers/11/approve')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_ADMIN)
      .send({
        expectedSubmissionVersion: 2,
        categoryDecisions: [
          { categoryId: 1, decision: 'rejected', reason: 'Not verified for PV.' },
          { categoryId: 3, decision: 'rejected', reason: 'Not verified for storage.' },
        ],
      })
    expect(noneApproved.status).toBe(422)

    // Partial approval: Solar Panels (1) approved, Batteries (3) rejected with reason
    const partial = await request(app)
      .post('/api/v1/admin/sellers/11/approve')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_ADMIN)
      .send({
        expectedSubmissionVersion: 2,
        categoryDecisions: [
          { categoryId: 1, decision: 'approved' },
          { categoryId: 3, decision: 'rejected', reason: 'Battery storage authorization missing.' },
        ],
      })
    expect(partial.status).toBe(200)
    expect(state.sellerCategories.map((p) => p.categoryId)).toEqual([1])
  })

  it('restricts product creation to approved categories, handles additional category requests & concurrency, and unpublishes on revocation', async () => {
    const { app, state } = buildEnv()
    state.sellers[11].kycStatus = 'approved'
    state.sellerCategories.push({ id: 1, sellerId: 11, categoryId: 1, status: 'approved', approvedBy: 9, approvedAt: new Date() })

    // Unauthorized category (3 = Batteries) blocked 403
    const unauthCreate = await request(app)
      .post('/api/v1/seller/products')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({
        title: 'Battery 5kWh',
        sku: 'BAT-5',
        categoryId: 3,
        description: 'High capacity LFP battery storage unit for residential solar.',
        pricePaise: 5000000,
      })
    expect(unauthCreate.status).toBe(403)

    // Additional category request for Inverters (2)
    const addReq = await request(app)
      .post('/api/v1/seller/category-requests')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({ categoryId: 2, reason: 'We supply hybrid solar inverters across Maharashtra.' })
    expect(addReq.status).toBe(201)
    const reqId = addReq.body.data.id

    // Duplicate pending request blocked 409; Seller self-approve blocked 403; Seller B cannot see Seller A requests
    const dupReq = await request(app)
      .post('/api/v1/seller/category-requests')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .send({ categoryId: 2, reason: 'Duplicate request test.' })
    expect(dupReq.status).toBe(409)

    expect((await request(app).post(`/api/v1/admin/category-requests/${reqId}/approve`).set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({})).status).toBe(403)
    const sellerBList = await request(app).get('/api/v1/seller/category-requests').set('Cookie', COOKIE_SELLER_B)
    expect(sellerBList.body.data.items).toHaveLength(0)

    // Concurrent admin approve vs reject -> one 200, one 409
    const [aRes, rRes] = await Promise.all([
      request(app).post(`/api/v1/admin/category-requests/${reqId}/approve`).set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({}),
      request(app).post(`/api/v1/admin/category-requests/${reqId}/reject`).set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({ reason: 'Concurrent reject test.' }),
    ])
    expect([aRes.status, rRes.status].sort()).toEqual([200, 409])

    // Revoke Solar Panels (1) -> unpublishes product 501 immediately
    const revokeRes = await request(app)
      .post('/api/v1/admin/sellers/11/categories/1/revoke')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_ADMIN)
      .send({ reason: 'Solar panel compliance check expired.' })
    expect(revokeRes.status).toBe(200)
    expect(state.products.find((p) => p.id === 501).publishedAt).toBeNull()
    expect(state.notifications.some((n) => n.type === 'category_permission_revoked')).toBe(true)
    expect(state.auditLogs.some((a) => a.action === 'admin.category_permission_revoked')).toBe(true)
  })
})
