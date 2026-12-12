import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import cookieParser from 'cookie-parser'
import request from 'supertest'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { requireAuth } from '../../src/middleware/auth/require-auth.js'
import { requireApprovedSeller } from '../../src/middleware/roles/require-role.js'
import { createPrivateStorage } from '../../src/services/storage/private-storage.js'

const ORIGIN = 'http://127.0.0.1:5173'
const COOKIE_SELLER_A = `aminoweb_sid=${'a'.repeat(64)}`
const COOKIE_SELLER_B = `aminoweb_sid=${'b'.repeat(64)}`
const COOKIE_BUYER = `aminoweb_sid=${'c'.repeat(64)}`
const COOKIE_ADMIN = `aminoweb_sid=${'d'.repeat(64)}`
const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')
const FAKE_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

describe('Phase 9 seller KYC workflow, private storage, and admin approval', () => {
  let tempRoot = ''

  afterEach(() => vi.clearAllMocks())

  afterAll(async () => {
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true })
    }
  })

  function buildStatefulEnv({ failOnInsert = false, failOnApproveNotif = false } = {}) {
    const state = {
      users: {
        1: { id: 1, email: 'sellera@example.com', fullName: 'Seller A', role: 'seller', status: 'active' },
        2: { id: 2, email: 'sellerb@example.com', fullName: 'Seller B', role: 'seller', status: 'active' },
        3: { id: 3, email: 'buyer@example.com', fullName: 'Buyer', role: 'buyer', status: 'active' },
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
          gstin: null,
          stateCode: 'MH',
          serviceRegion: 'Maharashtra',
          supportEmail: 'ops@alpha.in',
          supportPhone: '+91 9876543210',
          kycStatus: 'draft',
          kycSubmissionVersion: 0,
          reviewNote: null,
          reviewedBy: null,
          reviewedAt: null,
        },
        22: {
          id: 22,
          userId: 2,
          storeName: 'Beta Solar',
          storeSlug: 'beta-solar',
          businessName: 'Beta Solar Pvt Ltd',
          businessType: 'proprietorship',
          gstin: null,
          stateCode: 'KA',
          serviceRegion: '',
          supportEmail: '',
          supportPhone: '',
          kycStatus: 'draft',
          kycSubmissionVersion: 0,
          reviewNote: null,
          reviewedBy: null,
          reviewedAt: null,
        },
      },
      docs: [],
      categoryRequests: [],
      sellerCategories: [],
      nextDocId: 100,
      notifications: [],
      audits: [],
    }

    let activeActor = 1
    let txLock = Promise.resolve()

    const execQuery = async (sql, params = []) => {
      if (sql.includes('FROM sessions s')) {
        const u = state.users[activeActor]
        const sp = Object.values(state.sellers).find((s) => s.userId === u.id) || null
        return [[{
          sessionId: 1,
          userId: u.id,
          email: u.email,
          fullName: u.fullName,
          phone: null,
          role: u.role,
          userStatus: u.status,
          emailVerifiedAt: null,
          sellerProfileId: sp?.id ?? null,
          storeName: sp?.storeName ?? null,
          storeSlug: sp?.storeSlug ?? null,
          businessName: sp?.businessName ?? null,
          kycStatus: sp?.kycStatus ?? null,
          reviewNote: sp?.reviewNote ?? null,
        }]]
      }
      if (sql.includes('UPDATE sessions SET last_seen_at')) return [{ affectedRows: 1 }]
      if (sql.includes('FROM seller_profiles sp') && sql.includes('WHERE sp.user_id = ?')) {
        const sp = Object.values(state.sellers).find((s) => s.userId === params[0])
        if (!sp) return [[]]
        const u = state.users[sp.userId]
        return [[{ ...sp, email: u.email, fullName: u.fullName, userStatus: u.status }]]
      }
      if (sql.includes('FROM seller_profiles sp') && sql.includes('WHERE sp.id = ?')) {
        const sp = state.sellers[params[0]]
        if (!sp) return [[]]
        const u = state.users[sp.userId]
        return [[{ ...sp, email: u.email, ownerName: u.fullName, userStatus: u.status }]]
      }
      if (sql.includes('SELECT COUNT(*) AS total FROM seller_documents')) {
        return [[{ total: state.docs.filter((d) => d.sellerId === params[0]).length }]]
      }
      if (sql.includes('INSERT INTO seller_documents')) {
        if (failOnInsert) throw new Error('Simulated DB insert failure')
        const id = state.nextDocId++
        state.docs.push({
          id,
          sellerId: params[0],
          docType: params[1],
          objectKey: params[2],
          originalFilename: params[3],
          mimeType: params[4],
          sizeBytes: params[5],
          status: 'pending',
          reviewNote: null,
          reviewedAt: null,
          createdAt: new Date().toISOString(),
        })
        return [{ insertId: id }]
      }
      if (sql.includes('FROM seller_documents') && sql.includes('WHERE id = ? AND seller_id = ?')) {
        const doc = state.docs.find((d) => d.id === Number(params[0]) && d.sellerId === Number(params[1]))
        return [doc ? [doc] : []]
      }
      if (sql.includes('FROM seller_documents') && sql.includes('WHERE seller_id = ?')) {
        return [
          state.docs
            .filter((d) => d.sellerId === Number(params[0]))
            .map(({ objectKey: _omit, ...safe }) => safe),
        ]
      }
      if (sql.includes('UPDATE seller_documents') && sql.includes('SET doc_type = ?')) {
        const doc = state.docs.find((d) => d.id === Number(params[5]) && d.sellerId === Number(params[6]))
        if (!doc) return [{ affectedRows: 0 }]
        doc.docType = params[0]
        doc.objectKey = params[1]
        doc.originalFilename = params[2]
        doc.mimeType = params[3]
        doc.sizeBytes = params[4]
        return [{ affectedRows: 1 }]
      }
      if (sql.includes('UPDATE seller_documents') && sql.includes("SET status = 'approved'")) {
        for (const d of state.docs) {
          if (d.sellerId === Number(params[1]) && d.status === 'pending') d.status = 'approved'
        }
        return [{ affectedRows: 1 }]
      }
      if (sql.includes('DELETE FROM seller_documents')) {
        const idx = state.docs.findIndex((d) => d.id === Number(params[0]) && d.sellerId === Number(params[1]))
        if (idx === -1) return [{ affectedRows: 0 }]
        state.docs.splice(idx, 1)
        return [{ affectedRows: 1 }]
      }
      if (sql.includes("UPDATE seller_profiles") && sql.includes("kyc_status = 'submitted'")) {
        const sp = state.sellers[params[1]]
        sp.kycStatus = 'submitted'
        sp.kycSubmissionVersion = Number(params[0])
        return [{ affectedRows: 1 }]
      }
      if (sql.includes('SELECT id, active FROM categories WHERE id IN')) {
        return [[{ id: 1, active: 1 }]]
      }
      if (sql.includes('FROM categories WHERE active = TRUE')) {
        return [[{ id: 1, name: 'Solar Panels', slug: 'solar-panels', description: 'PV', sortOrder: 1 }]]
      }
      if (sql.includes('UPDATE seller_category_requests') && sql.includes("status = 'superseded'")) {
        for (const r of state.categoryRequests) {
          if (r.sellerId === Number(params[0]) && r.requestType === 'initial' && ['pending', 'rejected'].includes(r.status)) {
            r.status = 'superseded'
          }
        }
        return [{ affectedRows: 1 }]
      }
      if (sql.includes('INSERT INTO seller_category_requests')) {
        const [sellerId, categoryId, kycSubmissionVersion] = params
        state.categoryRequests.push({
          id: state.categoryRequests.length + 1,
          sellerId: Number(sellerId),
          categoryId: Number(categoryId),
          requestType: 'initial',
          status: 'pending',
          kycSubmissionVersion: Number(kycSubmissionVersion),
          categoryName: 'Solar Panels',
          categorySlug: 'solar-panels',
          categoryActive: true,
        })
        return [{ insertId: state.categoryRequests.length }]
      }
      if (sql.includes('FROM seller_category_requests scr') && sql.includes('FOR UPDATE')) {
        const [sellerId, ver] = params
        return [state.categoryRequests.filter((r) => r.sellerId === Number(sellerId) && r.status === 'pending' && r.kycSubmissionVersion === Number(ver))]
      }
      if (sql.includes('FROM seller_category_requests scr')) {
        return [state.categoryRequests.filter((r) => r.sellerId === Number(params[0]))]
      }
      if (sql.includes('FROM seller_categories sc')) {
        return [state.sellerCategories.filter((sc) => sc.sellerId === Number(params[0]) && sc.status === 'approved')]
      }
      if (sql.includes('UPDATE seller_category_requests SET status =')) {
        const reqRow = state.categoryRequests.find((r) => r.id === Number(params[2]))
        if (reqRow) reqRow.status = sql.includes("status = 'approved'") ? 'approved' : 'rejected'
        return [{ affectedRows: 1 }]
      }
      if (sql.includes('INSERT INTO seller_categories')) {
        const [sellerId, categoryId, approvedBy] = params
        state.sellerCategories.push({ sellerId: Number(sellerId), categoryId: Number(categoryId), status: 'approved', approvedBy, name: 'Solar Panels', slug: 'solar-panels' })
        return [{ insertId: state.sellerCategories.length }]
      }
      if (sql.includes('UPDATE seller_category_requests') && sql.includes("SET status = 'rejected'")) {
        for (const r of state.categoryRequests) {
          if (r.sellerId === Number(params[2]) && r.status === 'pending' && r.kycSubmissionVersion === Number(params[3])) {
            r.status = 'rejected'
          }
        }
        return [{ affectedRows: 1 }]
      }
      if (sql.includes('UPDATE seller_profiles') && sql.includes('SET kyc_status = ?')) {
        const sp = state.sellers[params[3]]
        sp.kycStatus = params[0]
        sp.reviewNote = params[1]
        sp.reviewedBy = params[2]
        sp.reviewedAt = new Date().toISOString()
        return [{ affectedRows: 1 }]
      }
      if (sql.includes('UPDATE seller_profiles') && sql.includes('SET store_name = ?')) {
        const sp = state.sellers[params[8]]
        sp.storeName = params[0]
        sp.businessName = params[1]
        sp.businessType = params[2]
        sp.gstin = params[3]
        sp.stateCode = params[4]
        sp.serviceRegion = params[5]
        sp.supportEmail = params[6]
        sp.supportPhone = params[7]
        return [{ affectedRows: 1 }]
      }
      if (sql.includes('INSERT INTO notifications')) {
        if (failOnApproveNotif && params[1] === 'kyc_approved') {
          throw new Error('Simulated notification DB failure')
        }
        state.notifications.push({ userId: params[0], type: params[1], title: params[2], body: params[3] })
        return [{ insertId: state.notifications.length }]
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        state.audits.push({ actorId: params[0], action: params[1], entityType: params[2], entityId: params[3] })
        return [{ insertId: state.audits.length }]
      }
      return [{ affectedRows: 1 }]
    }

    const pool = {
      query: vi.fn((sql, params) => execQuery(sql, params)),
      getConnection: vi.fn(async () => {
        let releaseLock
        const prev = txLock
        txLock = new Promise((res) => { releaseLock = res })
        await prev
        let snapshot = null
        return {
          beginTransaction: vi.fn(async () => {
            snapshot = JSON.stringify({ sellers: state.sellers, docs: state.docs, notifications: state.notifications, audits: state.audits })
          }),
          query: vi.fn((sql, params) => execQuery(sql, params)),
          execute: vi.fn((sql, params) => execQuery(sql, params)),
          commit: vi.fn(async () => { snapshot = null }),
          rollback: vi.fn(async () => {
            if (snapshot) {
              const restored = JSON.parse(snapshot)
              state.sellers = restored.sellers
              state.docs = restored.docs
              state.notifications = restored.notifications
              state.audits = restored.audits
            }
          }),
          release: vi.fn(() => releaseLock()),
        }
      }),
      _setActor: (id) => { activeActor = id },
      _state: state,
    }
    return pool
  }

  it('validates file signatures, size limits, orphan cleanup on DB failure, and private delivery', async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-kyc-'))
    const storage = createPrivateStorage({ rootDir: tempRoot })
    const pool = buildStatefulEnv()
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN, storage })

    // Invalid signature (SVG) rejected
    pool._setActor(1)
    await request(app)
      .post('/api/v1/seller/verification/documents')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .field('docType', 'gst_certificate')
      .attach('file', FAKE_SVG, { filename: 'evil.svg', contentType: 'image/svg+xml' })
      .expect(422)

    // Oversized (> 2MB) rejected
    const oversized = Buffer.concat([VALID_PDF, Buffer.alloc(2 * 1024 * 1024 + 100)])
    await request(app)
      .post('/api/v1/seller/verification/documents')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .field('docType', 'gst_certificate')
      .attach('file', oversized, { filename: 'big.pdf', contentType: 'application/pdf' })
      .expect(413)

    // Valid PDF upload succeeds & can be read via authenticated endpoint, never via public path
    const upRes = await request(app)
      .post('/api/v1/seller/verification/documents')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .field('docType', 'gst_certificate')
      .attach('file', VALID_PDF, { filename: 'gst.pdf', contentType: 'application/pdf' })
      .expect(201)

    const docId = upRes.body.data.document.id
    expect(JSON.stringify(upRes.body)).not.toContain('objectKey')

    const contentRes = await request(app)
      .get(`/api/v1/seller/verification/documents/${docId}/content`)
      .set('Cookie', COOKIE_SELLER_A)
      .expect(200)
    expect(contentRes.headers['cache-control']).toBe('private, no-store')

    // Cross-seller access/replace/delete rejected
    pool._setActor(2)
    await request(app).get(`/api/v1/seller/verification/documents/${docId}/content`).set('Cookie', COOKIE_SELLER_B).expect(404)
    await request(app)
      .put(`/api/v1/seller/verification/documents/${docId}`)
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_B)
      .field('docType', 'gst_certificate')
      .attach('file', VALID_PDF, 'gst.pdf')
      .expect(404)
    await request(app).delete(`/api/v1/seller/verification/documents/${docId}`).set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_B).expect(404)

    // Failed DB insert cleans up orphan file
    const failPool = buildStatefulEnv({ failOnInsert: true })
    const failDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-kyc-fail-'))
    const failApp = createApp({ pool: failPool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN, storage: createPrivateStorage({ rootDir: failDir }) })
    failPool._setActor(1)
    await request(failApp)
      .post('/api/v1/seller/verification/documents')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE_SELLER_A)
      .field('docType', 'gst_certificate')
      .attach('file', VALID_PDF, 'gst.pdf')
      .expect(500)
    const remainingFiles = await fs.readdir(path.join(failDir, 'kyc', '1')).catch(() => [])
    expect(remainingFiles).toHaveLength(0)
    await fs.rm(failDir, { recursive: true, force: true })
  })

  it('enforces full KYC state machine, concurrency, rollback, notifications, and selling eligibility', async () => {
    const subDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-kyc-flow-'))
    const storage = createPrivateStorage({ rootDir: subDir })
    const pool = buildStatefulEnv()
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN, storage })

    // Guard app for requireApprovedSeller
    const guardApp = express()
    guardApp.use(cookieParser())
    guardApp.post('/sell-action', requireAuth(pool), requireApprovedSeller, (_req, res) => res.json({ ok: true }))

    // 1. Incomplete submission rejected
    pool._setActor(1)
    await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).expect(422)

    // 2. Upload all 4 required documents
    for (const docType of ['gst_certificate', 'pan_card', 'cancelled_cheque', 'address_proof']) {
      await request(app)
        .post('/api/v1/seller/verification/documents')
        .set('Origin', ORIGIN)
        .set('Cookie', COOKIE_SELLER_A)
        .field('docType', docType)
        .attach('file', VALID_PDF, `${docType}.pdf`)
        .expect(201)
    }

    // 3. Submit succeeds, duplicate submit fails 409, seller cannot approve self
    await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ categoryIds: [1] }).expect(200)
    await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ categoryIds: [1] }).expect(409)
    await request(app).post('/api/v1/admin/sellers/11/approve').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ expectedSubmissionVersion: 1, categoryDecisions: [{ categoryId: 1, decision: 'approved' }] }).expect(403)

    // Buyer cannot access admin review
    pool._setActor(3)
    await request(app).post('/api/v1/admin/sellers/11/approve').set('Origin', ORIGIN).set('Cookie', COOKIE_BUYER).send({ expectedSubmissionVersion: 1, categoryDecisions: [{ categoryId: 1, decision: 'approved' }] }).expect(403)

    // Unapproved seller fails requireApprovedSeller
    pool._setActor(1)
    await request(guardApp).post('/sell-action').set('Cookie', COOKIE_SELLER_A).expect(403)

    // 4. Admin request-info requires reason, transitions to needs_info, seller corrects & resubmits
    pool._setActor(9)
    await request(app).post('/api/v1/admin/sellers/11/request-info').set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({ reason: '' }).expect(422)
    await request(app).post('/api/v1/admin/sellers/11/request-info').set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({ reason: 'Clarify service region.' }).expect(200)

    pool._setActor(1)
    await request(app).post('/api/v1/seller/verification/submit').set('Origin', ORIGIN).set('Cookie', COOKIE_SELLER_A).send({ categoryIds: [1] }).expect(200)

    // 5. Concurrent admin approvals -> one 200, one 409
    pool._setActor(9)
    const [res1, res2] = await Promise.all([
      request(app).post('/api/v1/admin/sellers/11/approve').set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({ note: 'Verified', expectedSubmissionVersion: 2, categoryDecisions: [{ categoryId: 1, decision: 'approved' }] }),
      request(app).post('/api/v1/admin/sellers/11/approve').set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({ note: 'Verified', expectedSubmissionVersion: 2, categoryDecisions: [{ categoryId: 1, decision: 'approved' }] }),
    ])
    const statuses = [res1.status, res2.status].sort()
    expect(statuses).toEqual([200, 409])
    expect(pool._state.notifications.some((n) => n.type === 'kyc_approved')).toBe(true)
    expect(pool._state.audits.some((a) => a.action === 'admin.seller_kyc_approved')).toBe(true)

    // Approved seller passes requireApprovedSeller; suspended fails
    pool._setActor(1)
    await request(guardApp).post('/sell-action').set('Cookie', COOKIE_SELLER_A).expect(200)
    pool._state.users[1].status = 'suspended'
    await request(guardApp).post('/sell-action').set('Cookie', COOKIE_SELLER_A).expect(403)

    // 6. Transaction rollback when approval notification fails
    const rbPool = buildStatefulEnv({ failOnApproveNotif: true })
    rbPool._state.sellers[11].kycStatus = 'submitted'
    rbPool._state.sellers[11].kycSubmissionVersion = 1
    rbPool._state.categoryRequests.push({ id: 1, sellerId: 11, categoryId: 1, requestType: 'initial', status: 'pending', kycSubmissionVersion: 1, categoryActive: true })
    rbPool._state.docs = ['gst_certificate', 'pan_card', 'cancelled_cheque', 'address_proof'].map((docType, idx) => ({
      id: 200 + idx,
      sellerId: 11,
      docType,
      objectKey: `kyc/11/${docType}.pdf`,
      originalFilename: `${docType}.pdf`,
      mimeType: 'application/pdf',
      sizeBytes: 47,
      status: 'pending',
    }))
    const rbApp = createApp({ pool: rbPool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN, storage })
    rbPool._setActor(9)
    await request(rbApp).post('/api/v1/admin/sellers/11/approve').set('Origin', ORIGIN).set('Cookie', COOKIE_ADMIN).send({ expectedSubmissionVersion: 1, categoryDecisions: [{ categoryId: 1, decision: 'approved' }] }).expect(500)
    expect(rbPool._state.sellers[11].kycStatus).toBe('submitted')

    await fs.rm(subDir, { recursive: true, force: true })
  })
})
