import { parsePositiveIntId } from '../buyer/buyer.validators.js'

export function createWishlistController(service) {
  return {
    async list(req, res, next) {
      try {
        const data = await service.listWishlist(req.auth.user.id)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async add(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.productId, 'productId')
        const data = await service.addProduct(req.auth.user.id, productId)
        return res.status(data.added ? 201 : 200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async remove(req, res, next) {
      try {
        const productId = parsePositiveIntId(req.params.productId, 'productId')
        const data = await service.removeProduct(req.auth.user.id, productId)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },
  }
}
