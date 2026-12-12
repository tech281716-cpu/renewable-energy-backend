import crypto from 'node:crypto'

export const SESSION_COOKIE_NAME = 'aminoweb_sid'
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex')
}

export function hashSessionToken(rawToken) {
  if (typeof rawToken !== 'string' || !/^[a-f0-9]{64}$/i.test(rawToken)) {
    return null
  }
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex')
}

export function getSessionCookieOptions({ isProduction = process.env.NODE_ENV === 'production', expiresAt } = {}) {
  const options = {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(isProduction),
    path: '/',
  }
  if (expiresAt instanceof Date) {
    options.expires = expiresAt
  }
  return options
}

export function setSessionCookie(res, rawToken, { isProduction = process.env.NODE_ENV === 'production', expiresAt } = {}) {
  res.cookie(SESSION_COOKIE_NAME, rawToken, getSessionCookieOptions({ isProduction, expiresAt }))
}

export function clearSessionCookie(res, { isProduction = process.env.NODE_ENV === 'production' } = {}) {
  res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions({ isProduction }))
}
