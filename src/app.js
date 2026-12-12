import cookieParser from 'cookie-parser'
import express from 'express'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorHandler, notFound } from './middleware/error-handler.js'
import { requireSameOrigin } from './middleware/origin-check/origin-check.js'
import { requestId } from './middleware/request-id.js'
import { safeLogger } from './middleware/safe-logger.js'
import { createAdminRouter } from './modules/admin/admin.routes.js'
import { createAuthRouter } from './modules/auth/auth.routes.js'
import { createBuyerRouter } from './modules/buyer/buyer.routes.js'
import { createCartRouter } from './modules/cart/cart.routes.js'
import { createCatalogRouter } from './modules/catalog/catalog.routes.js'
import { createCheckoutRouter } from './modules/checkout/checkout.routes.js'
import { createHealthRouter } from './modules/health/health.routes.js'
import { createPaymentsRouter, createWebhookRouter } from './modules/payments/payments.routes.js'
import { createReviewsRouter } from './modules/reviews/reviews.routes.js'
import { createSellerRouter } from './modules/seller/seller.routes.js'
import { createWishlistRouter } from './modules/wishlist/wishlist.routes.js'

const backendDir = path.dirname(fileURLToPath(import.meta.url))
const frontendDist = path.resolve(backendDir, '../../frontend/dist')

export function createApp({
  pool,
  logger = console,
  serveFrontend = process.env.NODE_ENV === 'production',
  appOrigin = process.env.APP_ORIGIN || 'http://127.0.0.1:5173',
  trustedProxies = process.env.TRUSTED_PROXIES || '',
  storage,
  paymentOptions = {},
} = {}) {
  const app = express()
  app.disable('x-powered-by')
  const trimmedProxies = String(trustedProxies).trim()
  const trustProxySetting = /^\d+$/.test(trimmedProxies)
    ? Number(trimmedProxies)
    : trimmedProxies
      ? trimmedProxies.split(',').map((s) => s.trim()).filter(Boolean)
      : false
  app.set('trust proxy', trustProxySetting)
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
        frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'https://*.razorpay.com'],
        connectSrc: ["'self'", 'https://api.razorpay.com', 'https://lumberjack.razorpay.com'],
      },
    },
  }))
  app.use(requestId)
  app.use(safeLogger(logger))

  // Dedicated high-ceiling webhook rate limiter + raw-body route BEFORE global browser rate limiter and express.json()
  const webhookLimiter = rateLimit({
    windowMs: 60_000,
    limit: 600,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({
      success: false,
      error: { code: 'rate_limited', message: 'Webhook rate limit exceeded.' },
      meta: { requestId: req.id },
    }),
  })
  app.use('/api/v1/webhooks/razorpay', webhookLimiter)
  app.use('/api/v1', createWebhookRouter(pool, paymentOptions))

  app.use(rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => req.path === '/api/v1/webhooks/razorpay',
    handler: (req, res) => res.status(429).json({
      success: false,
      error: { code: 'rate_limited', message: 'Too many requests. Try again shortly.' },
      meta: { requestId: req.id },
    }),
  }))

  app.use(express.json({ limit: '100kb', type: 'application/json' }))
  app.use(cookieParser())

  app.use(
    '/api/v1',
    requireSameOrigin({
      allowedOrigin: appOrigin,
      exemptPaths: ['/webhooks/razorpay', '/payments/razorpay/webhook'],
      multipartPaths: ['/seller/verification/documents', '/seller/products'],
    }),
  )
  app.use('/api/v1', createHealthRouter(pool, logger))
  app.use('/api/v1', createCatalogRouter(pool, { storage }))
  app.use('/api/v1', createAuthRouter(pool))
  app.use('/api/v1', createBuyerRouter(pool))
  app.use('/api/v1', createWishlistRouter(pool))
  app.use('/api/v1', createReviewsRouter(pool))
  app.use('/api/v1', createCartRouter(pool))
  app.use('/api/v1', createCheckoutRouter(pool))
  app.use('/api/v1', createPaymentsRouter(pool, paymentOptions))
  app.use('/api/v1', createSellerRouter(pool, { storage }))
  app.use('/api/v1', createAdminRouter(pool, { storage }))
  app.use('/api', notFound)

  if (serveFrontend && fs.existsSync(path.join(frontendDist, 'index.html'))) {
    app.use(express.static(frontendDist, { index: false, fallthrough: true, maxAge: '1h' }))
    app.get(/^\/(?!api(?:\/|$)).*/, (_req, res, next) => {
      res.sendFile(path.join(frontendDist, 'index.html'), (err) => {
        if (err) next(err)
      })
    })
  }

  app.use(notFound)
  app.use(errorHandler)
  return app
}
