import { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { createAuthRateLimiter } from '../../middleware/rate-limit/rate-limit.js'
import { requireApprovedSeller, requireRole } from '../../middleware/roles/require-role.js'
import { kycMultipartUpload, productImageMultipartUpload } from '../../middleware/uploads/multipart-upload.js'
import { createPrivateStorage } from '../../services/storage/private-storage.js'
import { createDashboardController } from '../dashboards/dashboard.controller.js'
import { createDashboardService } from '../dashboards/dashboard.service.js'
import { createFulfilmentService } from '../orders/fulfilment.service.js'
import { createSellerCategoriesService } from '../seller-categories/seller-categories.service.js'
import { createSellerProductsService } from './seller-products.service.js'
import { createSellerController } from './seller.controller.js'
import { createSellerService } from './seller.service.js'

export function createSellerRouter(pool, { storage = createPrivateStorage() } = {}) {
  const router = Router()
  const service = createSellerService(pool, { storage })
  const productsService = createSellerProductsService(pool, { storage })
  const categoriesService = createSellerCategoriesService(pool)
  const fulfilmentService = createFulfilmentService(pool)
  const dashboardService = createDashboardService(pool)
  const dashboardController = createDashboardController(dashboardService)
  const controller = createSellerController(service, productsService, categoriesService, fulfilmentService)
  const passwordLimiter = createAuthRateLimiter()

  router.use('/seller', requireAuth(pool), requireRole('seller'))

  router.get('/seller/dashboard', controller.dashboard)
  router.get('/seller/dashboard/summary', dashboardController.sellerSummary)
  router.get('/seller/dashboard/sales-series', dashboardController.sellerSalesSeries)
  router.get('/seller/dashboard/best-products', dashboardController.sellerBestProducts)
  router.get('/seller/dashboard/low-stock', dashboardController.sellerLowStock)
  router.get('/seller/dashboard/recent-orders', dashboardController.sellerRecentOrders)
  router.get('/seller/profile', controller.getProfile)
  router.patch('/seller/profile', controller.updateProfile)

  router.get('/seller/verification', controller.getVerification)
  router.patch('/seller/verification/business', controller.updateVerificationBusiness)
  router.post('/seller/verification/documents', kycMultipartUpload(), controller.uploadDocument)
  router.put('/seller/verification/documents/:id', kycMultipartUpload(), controller.replaceDocument)
  router.get('/seller/verification/documents/:id/content', controller.getDocumentContent)
  router.delete('/seller/verification/documents/:id', controller.deleteDocument)
  router.post('/seller/verification/submit', controller.submitVerification)

  router.get('/seller/categories', controller.getCategories)
  router.get('/seller/category-requests', controller.listCategoryRequests)
  router.post('/seller/category-requests', requireApprovedSeller, controller.createCategoryRequest)

  router.get('/seller/catalog-options', controller.getCatalogOptions)
  router.get('/seller/products', controller.listProducts)
  router.post('/seller/products', controller.createProduct)
  router.get('/seller/products/:id', controller.getProduct)
  router.patch('/seller/products/:id', controller.updateProduct)
  router.patch('/seller/products/:id/stock', controller.updateProductStock)
  router.post('/seller/products/:id/specifications', controller.upsertProductSpec)
  router.delete('/seller/products/:id/specifications/:specId', controller.deleteProductSpec)
  router.post('/seller/products/:id/images', productImageMultipartUpload(), controller.uploadProductImage)
  router.patch('/seller/products/:id/images/:imageId', controller.updateProductImage)
  router.delete('/seller/products/:id/images/:imageId', controller.deleteProductImage)
  router.get('/seller/products/:id/images/:imageId/content', controller.getProductImageContent)
  router.post('/seller/products/:id/subsidies', controller.proposeProductSubsidy)
  router.delete('/seller/products/:id/subsidies/:schemeId', controller.removeProductSubsidy)
  router.post('/seller/products/:id/submit', requireApprovedSeller, controller.submitProduct)
  router.post('/seller/products/:id/publish', requireApprovedSeller, controller.publishProduct)
  router.post('/seller/products/:id/unpublish', controller.unpublishProduct)
  router.post('/seller/products/:id/archive', controller.archiveProduct)
  router.get('/seller/inventory', controller.listInventory)
  router.get('/seller/orders', controller.listOrders)
  router.get('/seller/orders/:id', controller.getOrderDetail)
  router.post('/seller/orders/:id/accept', requireApprovedSeller, controller.acceptOrder)
  router.post('/seller/orders/:id/reject', requireApprovedSeller, controller.rejectOrder)
  router.post('/seller/orders/:id/pack', requireApprovedSeller, controller.packOrder)
  router.post('/seller/orders/:id/ship', requireApprovedSeller, controller.shipOrder)
  router.post('/seller/orders/:id/deliver', requireApprovedSeller, controller.deliverOrder)
  router.get('/seller/earnings', controller.getEarnings)

  router.get('/seller/notifications', controller.listNotifications)
  router.patch('/seller/notifications/:id/read', controller.markNotificationRead)
  router.post('/seller/security/change-password', passwordLimiter, controller.changePassword)

  return router
}
