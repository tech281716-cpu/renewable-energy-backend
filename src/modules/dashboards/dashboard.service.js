import {
  findSellerProfileIdByUserId,
  getAdminOrdersByStatus,
  getAdminPendingActions,
  getAdminRecentActivity,
  getAdminSalesSeries,
  getAdminSummary,
  getAdminTopCategories,
  getAdminTopSellers,
  getBuyerRecentOrders,
  getBuyerSummary,
  getSellerBestProducts,
  getSellerLowStockList,
  getSellerRecentOrders,
  getSellerSalesSeries,
  getSellerSummary,
} from './dashboard.repository.js'
import { resolveRangeDays } from './dashboard.validators.js'

function createError(status, code, message) {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}

export function createDashboardService(pool, { env = process.env, cacheTtlMs = 15000 } = {}) {
  const slaHours = Math.max(1, Number(env.SELLER_ACCEPT_SLA_HOURS || 48))
  const adminSummaryCache = new Map()

  async function requireSellerProfileId(sellerUserId) {
    const sellerId = await findSellerProfileIdByUserId(pool, sellerUserId)
    if (!sellerId) {
      throw createError(403, 'seller_profile_required', 'Seller profile not found.')
    }
    return sellerId
  }

  return {
    clearAdminSummaryCache() {
      adminSummaryCache.clear()
    },

    async getAdminSummary({ range = '30d' } = {}) {
      const days = resolveRangeDays(range)
      const cacheKey = `admin:summary:${days}`
      const now = Date.now()
      const cached = adminSummaryCache.get(cacheKey)
      if (cacheTtlMs > 0 && cached && cached.expiresAt > now) {
        return cached.value
      }
      const data = await getAdminSummary(pool, { days })
      const value = { range, days, ...data }
      if (cacheTtlMs > 0) {
        adminSummaryCache.set(cacheKey, { value, expiresAt: now + cacheTtlMs })
      }
      return value
    },

    async getAdminSalesSeries({ range = '30d' } = {}) {
      const days = resolveRangeDays(range)
      const result = await getAdminSalesSeries(pool, { days })
      return { range, days, timezone: 'Asia/Kolkata', ...result }
    },

    async getAdminOrdersByStatus({ range = '30d' } = {}) {
      const days = resolveRangeDays(range)
      const data = await getAdminOrdersByStatus(pool, { days })
      return { range, days, ...data }
    },

    async getAdminTopSellers({ range = '30d', limit = 10 } = {}) {
      const days = resolveRangeDays(range)
      const result = await getAdminTopSellers(pool, { days, limit })
      return { range, days, ...result }
    },

    async getAdminTopCategories({ range = '30d', limit = 10 } = {}) {
      const days = resolveRangeDays(range)
      const result = await getAdminTopCategories(pool, { days, limit })
      return { range, days, ...result }
    },

    async getAdminPendingActions() {
      return getAdminPendingActions(pool, { slaHours })
    },

    async getAdminRecentActivity({ limit = 15 } = {}) {
      const items = await getAdminRecentActivity(pool, { limit })
      return { items }
    },

    async getSellerSummary(sellerUserId, { range = '30d' } = {}) {
      const sellerId = await requireSellerProfileId(sellerUserId)
      const days = resolveRangeDays(range)
      const data = await getSellerSummary(pool, { sellerId, days })
      return { range, days, ...data }
    },

    async getSellerSalesSeries(sellerUserId, { range = '30d' } = {}) {
      const sellerId = await requireSellerProfileId(sellerUserId)
      const days = resolveRangeDays(range)
      const result = await getSellerSalesSeries(pool, { sellerId, days })
      return { range, days, timezone: 'Asia/Kolkata', ...result }
    },

    async getSellerBestProducts(sellerUserId, { range = '30d', limit = 10 } = {}) {
      const sellerId = await requireSellerProfileId(sellerUserId)
      const days = resolveRangeDays(range)
      const result = await getSellerBestProducts(pool, { sellerId, days, limit })
      return { range, days, ...result }
    },

    async getSellerLowStock(sellerUserId, { limit = 20 } = {}) {
      const sellerId = await requireSellerProfileId(sellerUserId)
      const products = await getSellerLowStockList(pool, { sellerId, limit })
      return { products }
    },

    async getSellerRecentOrders(sellerUserId, { limit = 10 } = {}) {
      const sellerId = await requireSellerProfileId(sellerUserId)
      const orders = await getSellerRecentOrders(pool, { sellerId, limit })
      return { orders }
    },

    async getBuyerSummary(buyerId, { range = '30d' } = {}) {
      const days = resolveRangeDays(range)
      const data = await getBuyerSummary(pool, { buyerId, days })
      return { range, days, ...data }
    },

    async getBuyerRecentOrders(buyerId, { limit = 10 } = {}) {
      const orders = await getBuyerRecentOrders(pool, { buyerId, limit })
      return { orders }
    },
  }
}
