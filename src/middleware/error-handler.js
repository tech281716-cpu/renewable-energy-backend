export function notFound(_req, res) {
  res.status(404).json({
    success: false,
    error: { code: 'not_found', message: 'The requested resource was not found.' },
    meta: { requestId: res.getHeader('X-Request-Id') },
  })
}

export function errorHandler(err, req, res, _next) {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      error: { code: 'invalid_json', message: 'Request body must be valid JSON.' },
      meta: { requestId: req.id },
    })
  }
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500
  const code = status === 500 ? 'internal_error' : (err.code ?? 'request_error')
  const message = status === 500 ? 'An unexpected error occurred.' : (err.publicMessage ?? 'The request could not be completed.')
  if (status === 500) {
    req.log?.error?.(JSON.stringify({ requestId: req.id, code: err.code ?? 'internal_error' }))
  }
  return res.status(status).json({
    success: false,
    error: { code, message, ...(err.fieldErrors ? { fieldErrors: err.fieldErrors } : {}) },
    meta: { requestId: req.id },
  })
}
