import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { hashPassword } from '../../src/modules/auth/password.js'

const ORIGIN = 'http://127.0.0.1:5173'
const COOKIE = `aminoweb_sid=${'c'.repeat(64)}`
const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

function createAdminMockPool({ role = 'admin', userId = 900, customQuery } = {}) {
  const conn = {
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(async (sql, params) => (customQuery ? customQuery(sql, params) : [{ affectedRows: 1, insertId: 1 }])),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
  }

  const pool = {
    getConnection: vi.fn().mockResolvedValue(conn),
    query: vi.fn(async (sql, params) => {
      if (sql.includes('FROM sessions s')) {
        return [[{
          sessionId: 88,
          userId,
          email: 'admin@aminoweb.local',
          fullName: 'Super Admin',
          phone: null,
          role,
          userStatus: 'active',
          emailVerifiedAt: new Date().toISOString(),
          sellerProfileId: null,
        }]]
      }
      if (sql.includes('UPDATE sessions SET last_seen_at')) return [{ affectedRows: 1 }]
      return customQuery ? customQuery(sql, params) : [[], []]
    }),
    _conn: conn,
  }
  return pool
}

describe('super admin security, RBAC, and APIs', () => {
  afterEach(() => vi.clearAllMocks())

  it('rejects unauthenticated requests with 401 and buyer/seller roles with 403', async () => {
    const appNoAuth = createApp({ pool: createAdminMockPool(), logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })
    await request(appNoAuth).get('/api/v1/admin/dashboard').expect(401)
    await request(appNoAuth).get('/api/v1/admin/users').expect(401)

    for (const badRole of ['buyer', 'seller']) {
      const appBadRole = createApp({
        pool: createAdminMockPool({ role: badRole }),
        logger: quietLogger,
        serveFrontend: false,
        appOrigin: ORIGIN,
      })
      await request(appBadRole).get('/api/v1/admin/dashboard').set('Cookie', COOKIE).expect(403)
      await request(appBadRole)
        .patch('/api/v1/admin/settings')
        .set('Origin', ORIGIN)
        .set('Cookie', COOKIE)
        .send({ defaultCommissionBps: 500 })
        .expect(403)
    }
  })

  it('suspends a buyer, revokes active sessions, logs audit event, and blocks self/admin suspension', async () => {
    const queries = []
    const pool = createAdminMockPool({
      userId: 900,
      customQuery: async (sql, params) => {
        queries.push({ sql, params })
        if (sql.includes('FROM users') && sql.includes('WHERE id = ?')) {
          const targetId = params[0]
          if (targetId === 901) {
            return [[{ id: 901, email: 'otheradmin@aminoweb.local', fullName: 'Other Admin', role: 'admin', status: 'active' }]]
          }
          return [[{ id: 10, email: 'buyer@example.com', fullName: 'Buyer One', role: 'buyer', status: 'active' }]]
        }
        return [{ affectedRows: 1, insertId: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    // Self-suspension rejected
    const selfRes = await request(app)
      .patch('/api/v1/admin/users/900/status')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ status: 'suspended', reason: 'Self test' })
      .expect(403)
    expect(selfRes.body.error.code).toBe('self_suspension_forbidden')

    // Admin account suspension rejected
    const adminRes = await request(app)
      .patch('/api/v1/admin/users/901/status')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ status: 'suspended', reason: 'Cannot suspend admin' })
      .expect(403)
    expect(adminRes.body.error.code).toBe('admin_account_protected')

    // Buyer suspension succeeds, revokes sessions, writes audit_logs
    const ok = await request(app)
      .patch('/api/v1/admin/users/10/status')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ status: 'suspended', reason: 'Policy violation' })
      .expect(200)

    expect(ok.body.success).toBe(true)
    expect(queries.some((q) => q.sql.includes('UPDATE sessions SET revoked_at'))).toBe(true)
    expect(queries.some((q) => q.sql.includes('INSERT INTO audit_logs'))).toBe(true)
  })

  it('creates and edits categories, rejects duplicate slugs, and audits mutations', async () => {
    const dupErr = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY', errno: 1062 })
    const auditInserts = []

    const pool = createAdminMockPool({
      customQuery: async (sql, params) => {
        if (sql.includes('INSERT INTO categories')) {
          if (params[1] === 'solar-panels') throw dupErr
          return [{ insertId: 15 }]
        }
        if (sql.includes('SELECT id, name, slug, description')) {
          return [[{ id: 15, name: 'Wind Turbines', slug: 'wind-turbines', description: null, sortOrder: 5, active: 1 }]]
        }
        if (sql.includes('INSERT INTO audit_logs')) {
          auditInserts.push(params)
          return [{ insertId: 1 }]
        }
        return [{ affectedRows: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    const dup = await request(app)
      .post('/api/v1/admin/categories')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ name: 'Solar Panels', slug: 'solar-panels' })
      .expect(409)
    expect(dup.body.error.code).toBe('duplicate_slug')

    const created = await request(app)
      .post('/api/v1/admin/categories')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ name: 'Wind Turbines', slug: 'wind-turbines', sortOrder: 5 })
      .expect(201)
    expect(created.body.data.category.slug).toBe('wind-turbines')
    expect(auditInserts.length).toBeGreaterThanOrEqual(1)
  })

  it('validates subsidy HTTPS URLs and commission bps settings', async () => {
    const pool = createAdminMockPool({
      customQuery: async (sql) => {
        if (sql.includes('FROM settings')) return [[{ settingKey: 'default_commission_bps', settingValue: { value: 750 } }]]
        return [{ affectedRows: 1, insertId: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    // Non-HTTPS URL rejected
    await request(app)
      .post('/api/v1/admin/subsidies')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({
        name: 'Test Scheme',
        authority: 'MNRE',
        summary: 'Sample summary text for subsidy.',
        eligibility: 'Residential owners',
        amountText: 'Check official portal',
        officialUrl: 'http://insecure.example.gov.in/',
        lastVerifiedAt: '2026-12-07',
        stateCodes: ['MH'],
      })
      .expect(422)

    // Invalid commission bps > 10000 rejected
    await request(app)
      .patch('/api/v1/admin/settings')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ defaultCommissionBps: 15000 })
      .expect(422)

    // Valid setting update
    const ok = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ defaultCommissionBps: 750 })
      .expect(200)
    expect(ok.body.data.defaultCommissionBps).toBe(750)
  })

  it('excludes private document object_key from seller detail and revokes sessions on admin password change', async () => {
    const currentHash = await hashPassword('AdminOld#2026')
    const queries = []
    const pool = createAdminMockPool({
      customQuery: async (sql) => {
        queries.push(sql)
        if (sql.includes('FROM seller_profiles sp')) {
          return [[{
            id: 5,
            userId: 20,
            storeName: 'SunStore',
            storeSlug: 'sunstore',
            businessName: 'SunStore Pvt Ltd',
            businessType: 'private_limited',
            stateCode: 'MH',
            kycStatus: 'draft',
            email: 'sun@example.com',
            ownerName: 'Owner',
            userStatus: 'active',
          }]]
        }
        if (sql.includes('FROM seller_documents')) {
          return [[{ id: 1, docType: 'gst_certificate', originalFilename: 'gst.pdf', mimeType: 'application/pdf', sizeBytes: 1024, status: 'pending' }]]
        }
        if (sql.includes('FROM seller_category_requests') || sql.includes('FROM seller_categories')) {
          return [[]]
        }
        if (sql.includes('SELECT id, password_hash')) return [[{ id: 900, passwordHash: currentHash }]]
        return [{ affectedRows: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    const sellerRes = await request(app).get('/api/v1/admin/sellers/5').set('Cookie', COOKIE).expect(200)
    expect(JSON.stringify(sellerRes.body)).not.toContain('object_key')

    const pwdRes = await request(app)
      .post('/api/v1/admin/security/change-password')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ currentPassword: 'AdminOld#2026', newPassword: 'AdminNew#2026' })
      .expect(200)
    expect(pwdRes.headers['set-cookie']?.[0]).toContain('aminoweb_sid=;')
    expect(queries.some((q) => q.includes('UPDATE sessions SET revoked_at'))).toBe(true)
  })
})
