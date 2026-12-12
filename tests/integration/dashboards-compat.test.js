import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { SESSION_COOKIE_NAME, generateSessionToken, hashSessionToken } from '../../src/modules/auth/session.js'
import { clearDashboardCapabilityCache } from '../../src/modules/dashboards/dashboard.sql.js'

const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }

function makeCompatPool({ migrated = false } = {}) {
  const token = generateSessionToken()
  const tokenHash = hashSessionToken(token)
  const executedSql = []

  const users = {
    1: { id: 1, email: 'admin@aminoweb.local', fullName: 'Admin', role: 'admin', status: 'active' },
    2: { id: 2, email: 'seller@aminoweb.local', fullName: 'Seller', role: 'seller', status: 'active' },
    3: { id: 3, email: 'buyer@aminoweb.local', fullName: 'Buyer', role: 'buyer', status: 'active' },
  }

  function runSql(sqlOrObj, params = []) {
    const sql = typeof sqlOrObj === 'string' ? sqlOrObj : sqlOrObj?.sql || ''
    const n = sql.replace(/\s+/g, ' ').trim()
    executedSql.push(n)

    if (!migrated) {
      if (
        n.includes('seller_order_refund_obligations') &&
        !n.includes('information_schema.TABLES')
      ) {
        throw new Error("ER_NO_SUCH_TABLE: Table 'aminoweb.seller_order_refund_obligations' doesn't exist")
      }
      if (
        n.includes('payment_exceptions') &&
        !n.includes('information_schema.TABLES')
      ) {
        throw new Error("ER_NO_SUCH_TABLE: Table 'aminoweb.payment_exceptions' doesn't exist")
      }
      if (n.includes('sla_flagged_at') && !n.includes('information_schema.COLUMNS')) {
        throw new Error("ER_BAD_FIELD_ERROR: Unknown column 'sla_flagged_at' in 'where clause'")
      }
    }

    if (n.includes('FROM sessions s INNER JOIN users u')) {
      const role = params[0] === tokenHash ? 1 : null
      if (!role) return [[]]
      return [[{
        sessionId: 1,
        expiresAt: new Date(Date.now() + 3600000),
        userId: 1,
        email: users[1].email,
        fullName: users[1].fullName,
        phone: null,
        role: currentRole,
        userStatus: 'active',
        emailVerifiedAt: new Date(),
        createdAt: new Date(),
      }]]
    }

    if (n.includes('FROM information_schema.TABLES')) {
      if (!migrated) return [[]]
      return [[
        { tableName: 'payment_exceptions' },
        { tableName: 'seller_order_refund_obligations' },
        { tableName: 'seller_order_events' },
      ]]
    }
    if (n.includes('FROM information_schema.COLUMNS')) {
      return [migrated ? [{ columnName: 'sla_flagged_at' }] : []]
    }

    if (n.startsWith('SELECT id FROM seller_profiles WHERE user_id = ?')) {
      return [[{ id: 10 }]]
    }

    if (n.includes('AS pendingKyc') || n.includes('FROM seller_profiles WHERE kyc_status IN')) {
      return [[{ count: 3 }]]
    }
    if (n.includes('FROM products WHERE status = \'pending_review\'')) {
      return [[{ count: 2 }]]
    }
    if (n.includes('FROM seller_category_requests WHERE status = \'pending\'')) {
      return [[{ count: 1 }]]
    }
    if (n.includes('FROM payment_exceptions WHERE status = \'open\'')) {
      return [[{ count: 4 }]]
    }
    if (n.includes('FROM seller_order_refund_obligations WHERE status = \'pending\'')) {
      return [[{ count: 5 }]]
    }
    if (n.includes('FROM seller_orders WHERE status = \'placed\'')) {
      return [[{ count: 2 }]]
    }

    if (n.includes('AS activeSellers')) return [[{ activeSellers: 4 }]]
    if (n.includes('AS activeCustomers')) return [[{ activeCustomers: 9 }]]
    if (n.includes('AS productsLive')) return [[{ productsLive: 6 }]]
    if (n.includes('AS gmvPaise') && n.includes('commissionEarnedPaise')) {
      return [[{ gmvPaise: 250000, ordersCount: 2, commissionEarnedPaise: 12500 }]]
    }
    if (n.includes('AS gmvPaise') && n.includes('pendingEarningsPaise')) {
      return [[{ gmvPaise: 150000, ordersCount: 1, pendingEarningsPaise: 142500, deliveredEarningsPaise: 0 }]]
    }
    if (n.includes('AS ordersCount') && !n.includes('gmvPaise')) return [[{ ordersCount: 2 }]]
    if (n.includes('AS ordersToAccept')) return [[{ ordersToAccept: 1 }]]
    if (n.includes('AS lowStockCount')) {
      return [[{ draft: 1, pendingReview: 0, approved: 2, rejected: 0, archived: 0, published: 2, lowStockCount: 1 }]]
    }
    if (n.includes('AS activeShipments')) return [[{ activeShipments: 1 }]]

    return [[]]
  }

  let currentRole = 'admin'
  const pool = {
    query: vi.fn(async (sql, params) => {
      try {
        return runSql(sql, params)
      } catch (err) {
        console.error('MOCK QUERY ERR:', err)
        throw err
      }
    }),
    execute: vi.fn(async (sql, params) => {
      try {
        return runSql(sql, params)
      } catch (err) {
        console.error('MOCK EXEC ERR:', err)
        throw err
      }
    }),
    setRole(role) {
      currentRole = role
    },
    executedSql,
  }

  return { pool, token }
}

describe('Phase D2.1 Dashboard schema compatibility (001-009 vs 010-012)', () => {
  afterEach(() => {
    clearDashboardCapabilityCache()
  })

  it('serves all 14 dashboard endpoints with HTTP 200 on 001-009 schema and marks refund-dependent metrics unavailable', async () => {
    clearDashboardCapabilityCache()
    const { pool, token } = makeCompatPool({ migrated: false })
    const app = createApp({ pool, logger: quietLogger })
    const cookie = `${SESSION_COOKIE_NAME}=${token}`

    // Admin (7 endpoints)
    pool.setRole('admin')
    const admSummary = await request(app).get('/api/v1/admin/dashboard/summary?range=30d').set('Cookie', cookie)
    expect(admSummary.status).toBe(200)
    expect(admSummary.body.data.financialMetricsAvailable).toBe(false)
    expect(admSummary.body.data.gmvPaise).toBeNull()
    expect(admSummary.body.data.commissionEarnedPaise).toBeNull()
    expect(admSummary.body.data.ordersCount).toBe(2)
    expect(admSummary.body.data.activeSellers).toBe(4)

    const admSeries = await request(app).get('/api/v1/admin/dashboard/sales-series?range=30d').set('Cookie', cookie)
    expect(admSeries.status).toBe(200)
    expect(admSeries.body.data.available).toBe(false)

    const admStatus = await request(app).get('/api/v1/admin/dashboard/orders-by-status?range=30d').set('Cookie', cookie)
    expect(admStatus.status).toBe(200)

    const admTopSellers = await request(app).get('/api/v1/admin/dashboard/top-sellers?range=30d').set('Cookie', cookie)
    expect(admTopSellers.status).toBe(200)
    expect(admTopSellers.body.data.available).toBe(false)

    const admTopCats = await request(app).get('/api/v1/admin/dashboard/top-categories?range=30d').set('Cookie', cookie)
    expect(admTopCats.status).toBe(200)
    expect(admTopCats.body.data.available).toBe(false)

    const admPending = await request(app).get('/api/v1/admin/dashboard/pending-actions').set('Cookie', cookie)
    expect(admPending.status).toBe(200)
    expect(admPending.body.data.pendingKyc).toBe(3)
    expect(admPending.body.data.pendingProductModeration).toBe(2)
    expect(admPending.body.data.pendingCategoryRequests).toBe(1)
    expect(admPending.body.data.overdueUnacceptedSuborders).toBe(2)
    expect(admPending.body.data.openPaymentExceptions).toBeNull()
    expect(admPending.body.data.pendingRefundObligations).toBeNull()

    const admActivity = await request(app).get('/api/v1/admin/dashboard/recent-activity').set('Cookie', cookie)
    expect(admActivity.status).toBe(200)

    // Seller (5 endpoints)
    pool.setRole('seller')
    const selSummary = await request(app).get('/api/v1/seller/dashboard/summary?range=30d').set('Cookie', cookie)
    expect(selSummary.status).toBe(200)
    expect(selSummary.body.data.financialMetricsAvailable).toBe(false)
    expect(selSummary.body.data.gmvPaise).toBeNull()
    expect(selSummary.body.data.pendingEarningsPaise).toBeNull()
    expect(selSummary.body.data.deliveredEarningsPaise).toBeNull()
    expect(selSummary.body.data.ordersToAccept).toBe(1)
    expect(selSummary.body.data.lowStockCount).toBe(1)

    const selSeries = await request(app).get('/api/v1/seller/dashboard/sales-series?range=30d').set('Cookie', cookie)
    expect(selSeries.status).toBe(200)
    expect(selSeries.body.data.available).toBe(false)

    const selBest = await request(app).get('/api/v1/seller/dashboard/best-products?range=30d').set('Cookie', cookie)
    expect(selBest.status).toBe(200)
    expect(selBest.body.data.available).toBe(false)

    const selLow = await request(app).get('/api/v1/seller/dashboard/low-stock').set('Cookie', cookie)
    expect(selLow.status).toBe(200)

    const selRecent = await request(app).get('/api/v1/seller/dashboard/recent-orders').set('Cookie', cookie)
    expect(selRecent.status).toBe(200)

    // Buyer (2 endpoints)
    pool.setRole('buyer')
    const buySummary = await request(app).get('/api/v1/buyer/dashboard/summary?range=30d').set('Cookie', cookie)
    expect(buySummary.status).toBe(200)
    expect(buySummary.body.data.activeShipments).toBe(1)

    const buyRecent = await request(app).get('/api/v1/buyer/dashboard/recent-orders').set('Cookie', cookie)
    expect(buyRecent.status).toBe(200)
  })

  it('returns full refund-adjusted financial metrics and queue counts when 010-012 tables exist', async () => {
    clearDashboardCapabilityCache()
    const { pool, token } = makeCompatPool({ migrated: true })
    const app = createApp({ pool, logger: quietLogger })
    const cookie = `${SESSION_COOKIE_NAME}=${token}`

    pool.setRole('admin')
    const admSummary = await request(app).get('/api/v1/admin/dashboard/summary?range=30d').set('Cookie', cookie)
    expect(admSummary.status).toBe(200)
    expect(admSummary.body.data.financialMetricsAvailable).toBe(true)
    expect(admSummary.body.data.gmvPaise).toBe(250000)
    expect(admSummary.body.data.commissionEarnedPaise).toBe(12500)

    const admPending = await request(app).get('/api/v1/admin/dashboard/pending-actions').set('Cookie', cookie)
    expect(admPending.status).toBe(200)
    expect(admPending.body.data.openPaymentExceptions).toBe(4)
    expect(admPending.body.data.pendingRefundObligations).toBe(5)

    pool.setRole('seller')
    const selSummary = await request(app).get('/api/v1/seller/dashboard/summary?range=30d').set('Cookie', cookie)
    expect(selSummary.status).toBe(200)
    expect(selSummary.body.data.financialMetricsAvailable).toBe(true)
    expect(selSummary.body.data.gmvPaise).toBe(150000)
    expect(selSummary.body.data.pendingEarningsPaise).toBe(142500)
  })
})
