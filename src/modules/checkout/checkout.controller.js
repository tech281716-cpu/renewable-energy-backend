import { parseWithSchema } from '../auth/auth.validators.js'
import { checkoutConfirmSchema, checkoutPreviewSchema } from './checkout.validators.js'

function getRequestMeta(req) {
  return {
    ipAddress: req.ip || null,
    userAgent: req.get('user-agent') || null,
  }
}

export function createCheckoutController(checkoutService) {
  return {
    async preview(req, res, next) {
      try {
        const input = parseWithSchema(checkoutPreviewSchema, req.body)
        const data = await checkoutService.previewCheckout(req.auth.user.id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async confirm(req, res, next) {
      try {
        const input = parseWithSchema(checkoutConfirmSchema, req.body)
        const data = await checkoutService.confirmCheckout(req.auth.user.id, input, getRequestMeta(req))
        return res.status(data.idempotentReplay ? 200 : 201).json({
          success: true,
          data,
          meta: { requestId: req.id },
        })
      } catch (err) {
        return next(err)
      }
    },
  }
}
