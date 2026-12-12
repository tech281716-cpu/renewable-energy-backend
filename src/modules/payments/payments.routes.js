import express, { Router } from 'express'
import { requireAuth } from '../../middleware/auth/require-auth.js'
import { requireRole } from '../../middleware/roles/require-role.js'
import { createPaymentsController } from './payments.controller.js'
import { createPaymentsService } from './payments.service.js'

export function createWebhookRouter(pool, options = {}) {
  const router = Router()
  const service = options.paymentsService || createPaymentsService(pool, options)
  const controller = createPaymentsController(service)

  router.post(
    '/webhooks/razorpay',
    express.raw({ type: 'application/json', limit: '256kb' }),
    controller.webhook,
  )

  return router
}

export function createPaymentsRouter(pool, options = {}) {
  const router = Router()
  const service = options.paymentsService || createPaymentsService(pool, options)
  const controller = createPaymentsController(service)

  router.get('/payments/config', requireAuth(pool), requireRole('buyer'), controller.publicConfig)
  router.post('/buyer/orders/:id/payment/initiate', requireAuth(pool), requireRole('buyer'), controller.initiate)
  router.post('/payments/verify', requireAuth(pool), requireRole('buyer'), controller.verify)
  router.post('/admin/payments/reconcile-pending', requireAuth(pool), requireRole('admin'), controller.reconcilePending)
  router.post('/admin/payments/:id/reconcile', requireAuth(pool), requireRole('admin'), controller.adminReconcile)
  router.get('/admin/payment-exceptions', requireAuth(pool), requireRole('admin'), controller.listExceptions)
  router.get('/admin/payment-exceptions/:id', requireAuth(pool), requireRole('admin'), controller.getException)
  router.post('/admin/payment-exceptions/:id/resolve', requireAuth(pool), requireRole('admin'), controller.resolveException)

  return router
}
