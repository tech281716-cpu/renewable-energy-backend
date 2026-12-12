import crypto from 'node:crypto'
import { recordAuditLog } from '../audit/audit.repository.js'
import {
  createSellerProfile,
  createSession,
  createUser,
  findActiveSessionByTokenHash,
  findUserByEmail,
  revokeSessionByTokenHash,
} from './auth.repository.js'
import { hashPassword, verifyPassword } from './password.js'
import { generateSessionToken, hashSessionToken, SESSION_TTL_MS } from './session.js'

function createHttpError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

function slugifyStoreName(name) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
  const suffix = crypto.randomBytes(3).toString('hex')
  return `${base || 'seller'}-${suffix}`
}

function toSafeUser(row) {
  return {
    id: row.id ?? row.userId,
    email: row.email,
    fullName: row.fullName,
    phone: row.phone ?? null,
    role: row.role,
    status: row.status ?? row.userStatus,
    emailVerifiedAt: row.emailVerifiedAt ?? null,
  }
}

function toSafeSellerProfile(row) {
  if (!row.sellerProfileId) return null
  return {
    id: row.sellerProfileId,
    storeName: row.storeName,
    storeSlug: row.storeSlug,
    businessName: row.businessName,
    kycStatus: row.kycStatus,
    reviewNote: row.reviewNote ?? null,
  }
}

export function createAuthService(pool) {
  return {
    async registerBuyer(input) {
      const passwordHash = await hashPassword(input.password)
      try {
        const userId = await createUser(pool, {
          email: input.email,
          fullName: input.fullName,
          phone: input.phone,
          passwordHash,
          role: 'buyer',
        })
        await recordAuditLog(pool, {
          actorId: userId,
          action: 'auth.buyer_registered',
          entityType: 'user',
          entityId: userId,
          metadata: { role: 'buyer' },
        })
        return {
          user: {
            id: userId,
            email: input.email,
            fullName: input.fullName,
            phone: input.phone ?? null,
            role: 'buyer',
            status: 'active',
            emailVerifiedAt: null,
          },
        }
      } catch (err) {
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw createHttpError(409, 'email_already_registered', 'An account with this email already exists.')
        }
        throw err
      }
    },

    async registerSeller(input) {
      const passwordHash = await hashPassword(input.password)
      const storeSlug = slugifyStoreName(input.storeName)
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const userId = await createUser(conn, {
          email: input.email,
          fullName: input.fullName,
          phone: input.phone,
          passwordHash,
          role: 'seller',
        })
        const sellerProfileId = await createSellerProfile(conn, {
          userId,
          storeName: input.storeName,
          storeSlug,
          businessName: input.businessName,
          businessType: input.businessType,
          gstin: input.gstin,
          stateCode: input.stateCode,
          serviceRegion: input.serviceRegion,
          supportEmail: input.supportEmail,
          supportPhone: input.supportPhone,
        })
        await recordAuditLog(conn, {
          actorId: userId,
          action: 'auth.seller_registered',
          entityType: 'seller_profile',
          entityId: sellerProfileId,
          metadata: { role: 'seller', kycStatus: 'draft' },
        })
        await conn.commit()
        return {
          user: {
            id: userId,
            email: input.email,
            fullName: input.fullName,
            phone: input.phone ?? null,
            role: 'seller',
            status: 'active',
            emailVerifiedAt: null,
          },
          sellerProfile: {
            id: sellerProfileId,
            storeName: input.storeName,
            storeSlug,
            businessName: input.businessName,
            kycStatus: 'draft',
            reviewNote: null,
          },
        }
      } catch (err) {
        await conn.rollback().catch(() => {})
        if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
          throw createHttpError(409, 'email_already_registered', 'An account with this email already exists.')
        }
        throw err
      } finally {
        conn.release()
      }
    },

    async login({ email, password, portal, ipAddress = null, userAgent = null }) {
      const user = await findUserByEmail(pool, email)
      if (!user) {
        throw createHttpError(401, 'invalid_credentials', 'Invalid email or password.')
      }

      const validPassword = await verifyPassword(password, user.passwordHash)
      if (!validPassword) {
        throw createHttpError(401, 'invalid_credentials', 'Invalid email or password.')
      }

      if (user.status === 'suspended') {
        throw createHttpError(403, 'account_suspended', 'This account has been suspended.')
      }

      if (user.role !== portal) {
        throw createHttpError(403, 'portal_role_mismatch', 'Use the sign-in portal assigned to your account role.')
      }

      const rawToken = generateSessionToken()
      const tokenHash = hashSessionToken(rawToken)
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS)

      await createSession(pool, {
        userId: user.id,
        tokenHash,
        ipAddress,
        userAgent,
        expiresAt,
      })

      await recordAuditLog(pool, {
        actorId: user.id,
        action: 'auth.login',
        entityType: 'user',
        entityId: user.id,
        metadata: { portal, role: user.role },
      })

      return {
        rawToken,
        expiresAt,
        user: toSafeUser(user),
        sellerProfile: toSafeSellerProfile(user),
      }
    },

    async logout(rawToken) {
      const tokenHash = hashSessionToken(rawToken)
      if (!tokenHash) return { revoked: false }

      const session = await findActiveSessionByTokenHash(pool, tokenHash)
      const revoked = await revokeSessionByTokenHash(pool, tokenHash)
      if (revoked && session) {
        await recordAuditLog(pool, {
          actorId: session.userId,
          action: 'auth.logout',
          entityType: 'user',
          entityId: session.userId,
          metadata: { role: session.role },
        })
      }
      return { revoked }
    },
  }
}
