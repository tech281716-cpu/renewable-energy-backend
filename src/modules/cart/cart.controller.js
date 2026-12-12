import { parseWithSchema } from '../auth/auth.validators.js'
import { parsePositiveIntId } from '../buyer/buyer.validators.js'
import { addCartItemSchema, updateCartItemSchema } from './cart.validators.js'

export function createCartController(cartService) {
  return {
    async getCart(req, res, next) {
      try {
        const data = await cartService.getCart(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async addItem(req, res, next) {
      try {
        const input = parseWithSchema(addCartItemSchema, req.body)
        const data = await cartService.addItem(req.auth.user.id, input)
        return res.status(201).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async updateItemQuantity(req, res, next) {
      try {
        const itemId = parsePositiveIntId(req.params.id, 'cart item')
        const input = parseWithSchema(updateCartItemSchema, req.body)
        const data = await cartService.updateItemQuantity(req.auth.user.id, itemId, input)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async removeItem(req, res, next) {
      try {
        const itemId = parsePositiveIntId(req.params.id, 'cart item')
        const data = await cartService.removeItem(req.auth.user.id, itemId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async clearCart(req, res, next) {
      try {
        const data = await cartService.clearCart(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },
  }
}
