import { clearSessionCookie, SESSION_COOKIE_NAME, setSessionCookie } from './session.js'
import {
  buyerRegisterSchema,
  loginSchema,
  parseWithSchema,
  sellerRegisterSchema,
} from './auth.validators.js'

export function createAuthController(authService) {
  return {
    async registerBuyer(req, res, next) {
      try {
        const input = parseWithSchema(buyerRegisterSchema, req.body)
        const data = await authService.registerBuyer(input)
        return res.status(201).json({
          success: true,
          data,
          meta: { requestId: req.id },
        })
      } catch (err) {
        return next(err)
      }
    },

    async registerSeller(req, res, next) {
      try {
        const input = parseWithSchema(sellerRegisterSchema, req.body)
        const data = await authService.registerSeller(input)
        return res.status(201).json({
          success: true,
          data,
          meta: { requestId: req.id },
        })
      } catch (err) {
        return next(err)
      }
    },

    async login(req, res, next) {
      try {
        const input = parseWithSchema(loginSchema, req.body)
        const result = await authService.login({
          ...input,
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
        })
        setSessionCookie(res, result.rawToken, { expiresAt: result.expiresAt })
        return res.status(200).json({
          success: true,
          data: {
            user: result.user,
            ...(result.sellerProfile ? { sellerProfile: result.sellerProfile } : {}),
          },
          meta: { requestId: req.id },
        })
      } catch (err) {
        return next(err)
      }
    },

    async logout(req, res, next) {
      try {
        const rawToken = req.cookies?.[SESSION_COOKIE_NAME]
        await authService.logout(rawToken)
        clearSessionCookie(res)
        return res.status(200).json({
          success: true,
          data: { loggedOut: true },
          meta: { requestId: req.id },
        })
      } catch (err) {
        return next(err)
      }
    },

    me(req, res) {
      return res.status(200).json({
        success: true,
        data: {
          user: req.auth.user,
          ...(req.auth.sellerProfile ? { sellerProfile: req.auth.sellerProfile } : {}),
        },
        meta: { requestId: req.id },
      })
    },
  }
}
