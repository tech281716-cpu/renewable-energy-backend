import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { hashPassword } from '../../src/modules/auth/password.js'

const ORIGIN = 'http://127.0.0.1:5173'
const COOKIE = `aminoweb_sid=${'b'.repeat(64)}`
const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

function createSessionMockPool({ role = 'buyer', userId = 101, customQuery } = {}) {
  const conn = {
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(async (sql, params) => (customQuery ? customQuery(sql, params) : [{ insertId: 1, affectedRows: 1 }])),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
  }

  const pool = {
    getConnection: vi.fn().mockResolvedValue(conn),
    query: vi.fn(async (sql, params) => {
      if (sql.includes('FROM sessions s')) {
        return [[{
          sessionId: 55,
          userId,
          email: 'buyer@example.com',
          fullName: 'Aarav Buyer',
          phone: '+91 9876543210',
          role,
          userStatus: 'active',
          emailVerifiedAt: null,
          sellerProfileId: null,
        }]]
      }
      if (sql.includes('UPDATE sessions SET last_seen_at')) {
        return [{ affectedRows: 1 }]
      }
      return customQuery ? customQuery(sql, params) : [[], []]
    }),
    _conn: conn,
  }
  return pool
}

describe('buyer dashboard security, ownership, and APIs', () => {
  afterEach(() => vi.clearAllMocks())

  it('rejects unauthenticated requests with 401 and seller/admin roles with 403', async () => {
    const appNoAuth = createApp({ pool: createSessionMockPool(), logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })
    await request(appNoAuth).get('/api/v1/buyer/dashboard').expect(401)
    await request(appNoAuth).get('/api/v1/buyer/addresses').expect(401)

    for (const badRole of ['seller', 'admin']) {
      const appBadRole = createApp({
        pool: createSessionMockPool({ role: badRole }),
        logger: quietLogger,
        serveFrontend: false,
        appOrigin: ORIGIN,
      })
      await request(appBadRole).get('/api/v1/buyer/dashboard').set('Cookie', COOKIE).expect(403)
      await request(appBadRole)
        .patch('/api/v1/buyer/profile')
        .set('Origin', ORIGIN)
        .set('Cookie', COOKIE)
        .send({ fullName: 'Blocked' })
        .expect(403)
    }
  })

  it('scopes profile updates to authenticated buyer and rejects privileged fields', async () => {
    const pool = createSessionMockPool({
      customQuery: async (sql) => {
        if (sql.includes('UPDATE users SET full_name')) return [{ affectedRows: 1 }]
        if (sql.includes('FROM users') && sql.includes('WHERE id = ?')) {
          return [[{ id: 101, email: 'buyer@example.com', fullName: 'Updated Name', phone: '+91 9999999999', role: 'buyer', status: 'active' }]]
        }
        return [{ insertId: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    // Privileged fields rejected
    await request(app)
      .patch('/api/v1/buyer/profile')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ fullName: 'Hack', role: 'admin' })
      .expect(422)

    await request(app)
      .patch('/api/v1/buyer/profile')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ fullName: 'Hack', email: 'other@example.com' })
      .expect(422)

    // Valid update
    const ok = await request(app)
      .patch('/api/v1/buyer/profile')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ fullName: 'Updated Name', phone: '+91 9999999999' })
      .expect(200)

    expect(ok.body.data.profile.fullName).toBe('Updated Name')
  })

  it('validates Indian addresses and blocks access/modification of another buyer address', async () => {
    const pool = createSessionMockPool({
      customQuery: async (sql, params) => {
        if (sql.includes('INSERT INTO addresses')) return [{ insertId: 12 }]
        if (sql.includes('SELECT id, label') && sql.includes('FROM addresses')) {
          const [addressId, buyerId] = params
          if (addressId === 999 && buyerId === 101) return [[]] // owned by someone else
          return [[{
            id: addressId,
            label: 'Home',
            recipientName: 'Aarav',
            phone: '+91 9876543210',
            line1: '12 Solar Lane',
            line2: null,
            city: 'Pune',
            stateCode: 'MH',
            pincode: '411001',
            isDefault: 1,
          }]]
        }
        if (sql.includes('DELETE FROM addresses')) {
          return [{ affectedRows: params[0] === 999 ? 0 : 1 }]
        }
        return [{ insertId: 1, affectedRows: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    // Invalid Indian PIN code
    await request(app)
      .post('/api/v1/buyer/addresses')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({
        recipientName: 'Aarav',
        phone: '+91 9876543210',
        line1: '12 Solar Lane',
        city: 'Pune',
        stateCode: 'MH',
        pincode: '000000',
      })
      .expect(422)

    // Valid create
    const created = await request(app)
      .post('/api/v1/buyer/addresses')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({
        label: 'Home',
        recipientName: 'Aarav',
        phone: '+91 9876543210',
        line1: '12 Solar Lane',
        city: 'Pune',
        stateCode: 'MH',
        pincode: '411001',
        isDefault: true,
      })
      .expect(201)
    expect(created.body.data.address.id).toBe(12)

    // Another buyer's address -> 404 on PATCH & DELETE
    await request(app)
      .patch('/api/v1/buyer/addresses/999')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ city: 'Mumbai' })
      .expect(404)

    await request(app)
      .delete('/api/v1/buyer/addresses/999')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .expect(404)

    // Owned delete -> 200
    await request(app)
      .delete('/api/v1/buyer/addresses/12')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .expect(200)
  })

  it('protects buyer orders and notifications by ownership', async () => {
    const pool = createSessionMockPool({
      customQuery: async (sql) => {
        if (sql.includes('FROM orders') && sql.includes('WHERE id = ? AND buyer_id = ?')) return [[]]
        if (sql.includes('FROM notifications') && sql.includes('WHERE id = ? AND user_id = ?')) return [[]]
        return [{ affectedRows: 0 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    await request(app).get('/api/v1/buyer/orders/888').set('Cookie', COOKIE).expect(404)
    await request(app).patch('/api/v1/buyer/notifications/888/read').set('Origin', ORIGIN).set('Cookie', COOKIE).expect(404)
  })

  it('rejects incorrect current password and revokes all sessions on valid password change', async () => {
    const currentHash = await hashPassword('OldSolar#2026')
    const queries = []
    const pool = createSessionMockPool({
      customQuery: async (sql) => {
        queries.push(sql)
        if (sql.includes('SELECT id, password_hash')) return [[{ id: 101, passwordHash: currentHash }]]
        return [{ affectedRows: 1 }]
      },
    })
    const app = createApp({ pool, logger: quietLogger, serveFrontend: false, appOrigin: ORIGIN })

    // Wrong current password -> 401
    const wrong = await request(app)
      .post('/api/v1/buyer/security/change-password')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ currentPassword: 'WrongPass#2026', newPassword: 'NewSolar#2026' })
      .expect(401)
    expect(wrong.body.error.code).toBe('invalid_current_password')

    // Valid password change -> 200, revokes sessions, clears cookie
    const ok = await request(app)
      .post('/api/v1/buyer/security/change-password')
      .set('Origin', ORIGIN)
      .set('Cookie', COOKIE)
      .send({ currentPassword: 'OldSolar#2026', newPassword: 'NewSolar#2026' })
      .expect(200)

    expect(ok.body.data.passwordChanged).toBe(true)
    expect(ok.headers['set-cookie']?.[0]).toContain('aminoweb_sid=;')
    expect(queries.some((q) => q.includes('UPDATE sessions SET revoked_at'))).toBe(true)
    expect(pool._conn.commit).toHaveBeenCalledTimes(1)
  })
})
