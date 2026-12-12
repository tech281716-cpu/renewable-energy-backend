export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    const userRole = req.auth?.user?.role
    if (!userRole) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthenticated', message: 'Authentication is required.' },
        meta: { requestId: req.id },
      })
    }

    if (!allowedRoles.includes(userRole)) {
      return res.status(403).json({
        success: false,
        error: { code: 'forbidden', message: 'You do not have permission to perform this action.' },
        meta: { requestId: req.id },
      })
    }

    return next()
  }
}

export function isSellerEligibleToSell({ user, sellerProfile } = {}) {
  return Boolean(
    user &&
    user.role === 'seller' &&
    user.status === 'active' &&
    sellerProfile &&
    sellerProfile.kycStatus === 'approved',
  )
}

export function requireApprovedSeller(req, res, next) {
  const user = req.auth?.user
  const sellerProfile = req.auth?.sellerProfile

  if (!user) {
    return res.status(401).json({
      success: false,
      error: { code: 'unauthenticated', message: 'Authentication is required.' },
      meta: { requestId: req.id },
    })
  }

  if (user.role !== 'seller') {
    return res.status(403).json({
      success: false,
      error: { code: 'forbidden', message: 'Seller access is required.' },
      meta: { requestId: req.id },
    })
  }

  if (user.status !== 'active') {
    return res.status(403).json({
      success: false,
      error: { code: 'account_suspended', message: 'Seller account is suspended.' },
      meta: { requestId: req.id },
    })
  }

  if (!isSellerEligibleToSell({ user, sellerProfile })) {
    return res.status(403).json({
      success: false,
      error: { code: 'seller_not_approved', message: 'Seller verification must be approved before performing this action.' },
      meta: { requestId: req.id },
    })
  }

  return next()
}

export function assertOwnership(ownerId, authenticatedId) {
  if (!authenticatedId || Number(ownerId) !== Number(authenticatedId)) {
    const err = new Error('Forbidden')
    err.status = 403
    err.code = 'forbidden'
    err.publicMessage = 'You do not have access to this resource.'
    throw err
  }
}
