import { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { createAuthRateLimiter } from '../../middleware/rate-limit/rate-limit.js'
import { requireRole } from '../../middleware/roles/require-role.js'
import { createPrivateStorage } from '../../services/storage/private-storage.js'
import { createDashboardController } from '../dashboards/dashboard.controller.js'
import { createDashboardService } from '../dashboards/dashboard.service.js'
import { createFulfilmentService } from '../orders/fulfilment.service.js'
import { createSellerCategoriesService } from '../seller-categories/seller-categories.service.js'
import { createAdminProductsService } from './admin-products.service.js'
import { createAdminController } from './admin.controller.js'
import { createAdminService } from './admin.service.js'

export function createAdminRouter(pool, { storage = createPrivateStorage() } = {}) {
  const router = Router()
  const service = createAdminService(pool, { storage })
  const adminProductsService = createAdminProductsService(pool, { storage })
  const sellerCategoriesService = createSellerCategoriesService(pool)
  const fulfilmentService = createFulfilmentService(pool)
  const dashboardService = createDashboardService(pool)
  const dashboardController = createDashboardController(dashboardService)
  const controller = createAdminController(service, adminProductsService, sellerCategoriesService, fulfilmentService)
  const passwordLimiter = createAuthRateLimiter()

  router.use('/admin', requireAuth(pool), requireRole('admin'))

  router.get('/admin/dashboard', controller.dashboard)
  router.get('/admin/dashboard/summary', dashboardController.adminSummary)
  router.get('/admin/dashboard/sales-series', dashboardController.adminSalesSeries)
  router.get('/admin/dashboard/orders-by-status', dashboardController.adminOrdersByStatus)
  router.get('/admin/dashboard/top-sellers', dashboardController.adminTopSellers)
  router.get('/admin/dashboard/top-categories', dashboardController.adminTopCategories)
  router.get('/admin/dashboard/pending-actions', dashboardController.adminPendingActions)
  router.get('/admin/dashboard/recent-activity', dashboardController.adminRecentActivity)

  router.get('/admin/users', controller.listUsers)
  router.get('/admin/users/:id', controller.getUserDetail)
  router.patch('/admin/users/:id/status', controller.updateUserStatus)

  router.get('/admin/sellers', controller.listSellers)
  router.get('/admin/sellers/:id', controller.getSellerDetail)
  router.get('/admin/sellers/:id/documents/:documentId/content', controller.getSellerDocumentContent)
  router.post('/admin/sellers/:id/approve', controller.approveSeller)
  router.post('/admin/sellers/:id/request-info', controller.requestSellerInfo)
  router.post('/admin/sellers/:id/reject', controller.rejectSeller)
  router.get('/admin/sellers/:id/categories', controller.getSellerCategories)
  router.post('/admin/sellers/:id/categories/:categoryId/revoke', controller.revokeSellerCategory)

  router.get('/admin/category-requests', controller.listCategoryRequests)
  router.get('/admin/category-requests/:id', controller.getCategoryRequestDetail)
  router.post('/admin/category-requests/:id/approve', controller.approveCategoryRequest)
  router.post('/admin/category-requests/:id/reject', controller.rejectCategoryRequest)

  router.get('/admin/products', controller.listProducts)
  router.get('/admin/products/:id', controller.getProductDetail)
  router.get('/admin/products/:id/images/:imageId/content', controller.getProductImageContent)
  router.post('/admin/products/:id/approve', controller.approveProduct)
  router.post('/admin/products/:id/reject', controller.rejectProduct)
  router.post('/admin/products/:id/unpublish', controller.unpublishProduct)
  router.post('/admin/products/:id/archive', controller.archiveProduct)
  router.post('/admin/products/:id/subsidies/:schemeId/review', controller.reviewProductSubsidy)

  router.get('/admin/categories', controller.listCategories)
  router.post('/admin/categories', controller.createCategory)
  router.patch('/admin/categories/:id', controller.updateCategory)

  router.get('/admin/brands', controller.listBrands)
  router.post('/admin/brands', controller.createBrand)
  router.patch('/admin/brands/:id', controller.updateBrand)

  router.get('/admin/orders', controller.listOrders)
  router.get('/admin/orders/:id', controller.getOrderDetail)
  router.post('/admin/suborders/:id/override', controller.overrideSuborder)
  router.post('/admin/fulfilment/run-jobs', controller.runFulfilmentJobs)

  router.get('/admin/subsidies', controller.listSubsidies)
  router.post('/admin/subsidies', controller.createSubsidy)
  router.patch('/admin/subsidies/:id', controller.updateSubsidy)

  router.get('/admin/payments', controller.listPayments)
  router.get('/admin/audit', controller.listAuditLogs)

  router.get('/admin/settings', controller.getSettings)
  router.patch('/admin/settings', controller.updateSettings)

  router.post('/admin/security/change-password', passwordLimiter, controller.changePassword)

  return router
}
