import { parseWithSchema } from '../auth/auth.validators.js'
import { dashboardRangeQuerySchema } from './dashboard.validators.js'

export function createDashboardController(dashboardService) {
  return {
    async adminSummary(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getAdminSummary(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async adminSalesSeries(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getAdminSalesSeries(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async adminOrdersByStatus(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getAdminOrdersByStatus(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async adminTopSellers(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getAdminTopSellers(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async adminTopCategories(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getAdminTopCategories(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async adminPendingActions(req, res, next) {
      try {
        const data = await dashboardService.getAdminPendingActions()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async adminRecentActivity(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getAdminRecentActivity(query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async sellerSummary(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getSellerSummary(req.auth.user.id, query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async sellerSalesSeries(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getSellerSalesSeries(req.auth.user.id, query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async sellerBestProducts(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getSellerBestProducts(req.auth.user.id, query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async sellerLowStock(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getSellerLowStock(req.auth.user.id, query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async sellerRecentOrders(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getSellerRecentOrders(req.auth.user.id, query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async buyerSummary(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getBuyerSummary(req.auth.user.id, query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async buyerRecentOrders(req, res, next) {
      try {
        const query = parseWithSchema(dashboardRangeQuerySchema, req.query)
        const data = await dashboardService.getBuyerRecentOrders(req.auth.user.id, query)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },
  }
}
