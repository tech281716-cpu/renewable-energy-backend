import { describe, expect, it } from 'vitest'
import { assertOwnership } from '../../src/middleware/roles/require-role.js'
import { hashPassword, verifyPassword } from '../../src/modules/auth/password.js'
import { generateSessionToken, getSessionCookieOptions, hashSessionToken } from '../../src/modules/auth/session.js'

describe('auth password and session security utilities', () => {
  it('hashes passwords with unique salts and verifies in constant time', async () => {
    const hashA = await hashPassword('SolarGrid#2026')
    const hashB = await hashPassword('SolarGrid#2026')

    expect(hashA).toMatch(/^scrypt\$N=\d+,r=\d+,p=\d+\$[a-f0-9]{32}\$[a-f0-9]{128}$/)
    expect(hashA).not.toBe(hashB)
    expect(await verifyPassword('SolarGrid#2026', hashA)).toBe(true)
    expect(await verifyPassword('WrongPass#2026', hashA)).toBe(false)
  })

  it('enforces bounded password lengths without silent truncation', async () => {
    await expect(hashPassword('Short1!')).rejects.toThrow(/between 10 and 128/)
    await expect(hashPassword('A'.repeat(129))).rejects.toThrow(/between 10 and 128/)
  })

  it('generates 256-bit opaque tokens and deterministic SHA-256 hashes', () => {
    const token = generateSessionToken()
    expect(token).toMatch(/^[a-f0-9]{64}$/)
    const digest = hashSessionToken(token)
    expect(digest).toMatch(/^[a-f0-9]{64}$/)
    expect(digest).not.toBe(token)
    expect(hashSessionToken('not-a-valid-token')).toBeNull()
  })

  it('builds HttpOnly SameSite=Lax cookie options aligned with environment', () => {
    const expiresAt = new Date(Date.now() + 3600_000)
    const devOpts = getSessionCookieOptions({ isProduction: false, expiresAt })
    const prodOpts = getSessionCookieOptions({ isProduction: true, expiresAt })

    expect(devOpts).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/',
      expires: expiresAt,
    })
    expect(prodOpts.secure).toBe(true)
    expect(prodOpts.domain).toBeUndefined()
  })

  it('enforces ownership checks', () => {
    expect(() => assertOwnership(10, 10)).not.toThrow()
    expect(() => assertOwnership(10, 11)).toThrow(/Forbidden/)
  })
})
