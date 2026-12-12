import { rateLimit } from 'express-rate-limit'

export function createAuthRateLimiter({ maxRequests = 25, windowMs = 15 * 60_000 } = {}) {
  return rateLimit({
    windowMs,
    limit: maxRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    handler: (req, res) => res.status(429).json({
      success: false,
      error: { code: 'auth_rate_limited', message: 'Too many authentication attempts. Try again later.' },
      meta: { requestId: req.id },
    }),
  })
}
