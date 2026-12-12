import { findActiveSessionByTokenHash, touchSessionLastSeen } from '../../modules/auth/auth.repository.js'
import { hashSessionToken, SESSION_COOKIE_NAME } from '../../modules/auth/session.js'

export function requireAuth(pool) {
  return async (req, res, next) => {
    try {
      const rawToken = req.cookies?.[SESSION_COOKIE_NAME]
      const tokenHash = hashSessionToken(rawToken)
      if (!tokenHash) {
        return res.status(401).json({
          success: false,
          error: { code: 'unauthenticated', message: 'Authentication is required.' },
          meta: { requestId: req.id },
        })
      }

      const session = await findActiveSessionByTokenHash(pool, tokenHash)
      if (!session) {
        return res.status(401).json({
          success: false,
          error: { code: 'unauthenticated', message: 'Your session is invalid or has expired.' },
          meta: { requestId: req.id },
        })
      }

      if (session.userStatus === 'suspended') {
        return res.status(403).json({
          success: false,
          error: { code: 'account_suspended', message: 'This account has been suspended.' },
          meta: { requestId: req.id },
        })
      }

      req.auth = {
        sessionId: session.sessionId,
        tokenHash,
        user: {
          id: session.userId,
          email: session.email,
          fullName: session.fullName,
          phone: session.phone,
          role: session.role,
          status: session.userStatus,
          emailVerifiedAt: session.emailVerifiedAt,
        },
        sellerProfile: session.sellerProfileId
          ? {
              id: session.sellerProfileId,
              storeName: session.storeName,
              storeSlug: session.storeSlug,
              businessName: session.businessName,
              kycStatus: session.kycStatus,
              reviewNote: session.reviewNote,
            }
          : null,
      }

      // Best-effort last_seen_at update without blocking request on failure
      touchSessionLastSeen(pool, session.sessionId).catch(() => {})
      return next()
    } catch (error) {
      return next(error)
    }
  }
}
