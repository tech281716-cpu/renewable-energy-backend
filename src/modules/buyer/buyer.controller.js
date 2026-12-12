import { parseWithSchema } from '../auth/auth.validators.js'
import { clearSessionCookie } from '../auth/session.js'
import { optionalNoteSchema } from '../orders/fulfilment.validators.js'
import {
  addressCreateSchema,
  addressUpdateSchema,
  changePasswordSchema,
  paginationQuerySchema,
  parsePositiveIntId,
  updateProfileSchema,
} from './buyer.validators.js'

export function createBuyerController(buyerService, fulfilmentService) {
  return {
    async dashboard(req, res, next) {
      try {
        const data = await buyerService.getDashboard(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getProfile(req, res, next) {
      try {
        const data = await buyerService.getProfile(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateProfile(req, res, next) {
      try {
        const input = parseWithSchema(updateProfileSchema, req.body)
        const data = await buyerService.updateProfile(req.auth.user.id, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listAddresses(req, res, next) {
      try {
        const data = await buyerService.listAddresses(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async createAddress(req, res, next) {
      try {
        const input = parseWithSchema(addressCreateSchema, req.body)
        const data = await buyerService.createAddress(req.auth.user.id, input)
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateAddress(req, res, next) {
      try {
        const addressId = parsePositiveIntId(req.params.id, 'address')
        const patch = parseWithSchema(addressUpdateSchema, req.body)
        const data = await buyerService.updateAddress(req.auth.user.id, addressId, patch)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async deleteAddress(req, res, next) {
      try {
        const addressId = parsePositiveIntId(req.params.id, 'address')
        const data = await buyerService.deleteAddress(req.auth.user.id, addressId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listOrders(req, res, next) {
      try {
        const pagination = parseWithSchema(paginationQuerySchema, req.query)
        const data = await buyerService.listOrders(req.auth.user.id, pagination)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getOrderDetail(req, res, next) {
      try {
        const orderId = parsePositiveIntId(req.params.id, 'order')
        const data = await buyerService.getOrderDetail(req.auth.user.id, orderId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listNotifications(req, res, next) {
      try {
        const pagination = parseWithSchema(paginationQuerySchema, req.query)
        const data = await buyerService.listNotifications(req.auth.user.id, pagination)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async markNotificationRead(req, res, next) {
      try {
        const notificationId = parsePositiveIntId(req.params.id, 'notification')
        const data = await buyerService.markNotificationRead(req.auth.user.id, notificationId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async changePassword(req, res, next) {
      try {
        const input = parseWithSchema(changePasswordSchema, req.body)
        const data = await buyerService.changePassword(req.auth.user.id, input)
        clearSessionCookie(res)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async cancelOrder(req, res, next) {
      try {
        const orderId = parsePositiveIntId(req.params.id, 'order')
        const data = await buyerService.cancelUnpaidOrder(req.auth.user.id, orderId, {
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async confirmSuborderDelivery(req, res, next) {
      try {
        const suborderId = parsePositiveIntId(req.params.id, 'seller order')
        const input = parseWithSchema(optionalNoteSchema, req.body || {})
        const data = await fulfilmentService.confirmDeliveryByBuyer(req.auth.user.id, suborderId, input, {
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },
  }
}
