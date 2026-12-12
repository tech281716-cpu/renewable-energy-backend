const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function requireSameOrigin({
  allowedOrigin = process.env.APP_ORIGIN || 'http://127.0.0.1:5173',
  exemptPaths = [],
  multipartPaths = [],
} = {}) {
  const normalizedAllowed = new URL(allowedOrigin).origin

  return (req, res, next) => {
    if (!MUTATION_METHODS.has(req.method)) return next()
    if (exemptPaths.includes(req.path)) return next()

    const origin = req.get('origin')
    if (!origin || origin === 'null') {
      return res.status(403).json({
        success: false,
        error: { code: 'origin_rejected', message: 'Cross-origin or missing-origin request rejected.' },
        meta: { requestId: req.id },
      })
    }

    let parsedOrigin
    try {
      parsedOrigin = new URL(origin).origin
    } catch {
      return res.status(403).json({
        success: false,
        error: { code: 'origin_rejected', message: 'Invalid request origin.' },
        meta: { requestId: req.id },
      })
    }

    if (parsedOrigin !== normalizedAllowed) {
      return res.status(403).json({
        success: false,
        error: { code: 'origin_rejected', message: 'Cross-origin request rejected.' },
        meta: { requestId: req.id },
      })
    }

    const contentLength = Number(req.get('content-length') || 0)
    const allowMultipart = multipartPaths.some((prefix) => req.path.startsWith(prefix)) && req.is('multipart/form-data')
    if (contentLength > 0 && !req.is('application/json') && !allowMultipart) {
      return res.status(415).json({
        success: false,
        error: { code: 'unsupported_media_type', message: 'Expected application/json content type.' },
        meta: { requestId: req.id },
      })
    }

    return next()
  }
}
