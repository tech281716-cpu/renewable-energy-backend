import { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { createAuthRateLimiter } from '../../middleware/rate-limit/rate-limit.js'
import { requireRole } from '../../middleware/roles/require-role.js'
import { createDashboardController } from '../dashboards/dashboard.controller.js'
import { createDashboardService } from '../dashboards/dashboard.service.js'
import { createFulfilmentService } from '../orders/fulfilment.service.js'
import { createBuyerController } from './buyer.controller.js'
import { createBuyerService } from './buyer.service.js'

export function createBuyerRouter(pool) {
  const router = Router()
  const service = createBuyerService(pool)
  const fulfilmentService = createFulfilmentService(pool)
  const dashboardService = createDashboardService(pool)
  const dashboardController = createDashboardController(dashboardService)
  const controller = createBuyerController(service, fulfilmentService)
  const passwordLimiter = createAuthRateLimiter()

  router.use('/buyer', requireAuth(pool), requireRole('buyer'))

  router.get('/buyer/dashboard', controller.dashboard)
  router.get('/buyer/dashboard/summary', dashboardController.buyerSummary)
  router.get('/buyer/dashboard/recent-orders', dashboardController.buyerRecentOrders)
  router.get('/buyer/profile', controller.getProfile)
  router.patch('/buyer/profile', controller.updateProfile)

  router.get('/buyer/addresses', controller.listAddresses)
  router.post('/buyer/addresses', controller.createAddress)
  router.patch('/buyer/addresses/:id', controller.updateAddress)
  router.delete('/buyer/addresses/:id', controller.deleteAddress)

  router.get('/buyer/orders', controller.listOrders)
  router.get('/buyer/orders/:id', controller.getOrderDetail)
  router.post('/buyer/orders/:id/cancel', controller.cancelOrder)
  router.post('/buyer/suborders/:id/confirm-delivery', controller.confirmSuborderDelivery)

  router.get('/buyer/notifications', controller.listNotifications)
  router.patch('/buyer/notifications/:id/read', controller.markNotificationRead)

  router.post('/buyer/security/change-password', passwordLimiter, controller.changePassword)

  return router
}
