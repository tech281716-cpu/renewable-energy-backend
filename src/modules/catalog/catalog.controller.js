import { parseWithSchema } from '../auth/auth.validators.js'
import { parsePositiveIntId } from '../buyer/buyer.validators.js'
import { catalogProductsQuerySchema, productSlugParamSchema } from './catalog.validators.js'

export function createCatalogController(catalogService) {
  return {
    async listCategories(req, res, next) {
      try {
        const data = await catalogService.listCategories()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listBrands(req, res, next) {
      try {
        const data = await catalogService.listBrands()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async listProducts(req, res, next) {
      try {
        const filters = parseWithSchema(catalogProductsQuerySchema, req.query)
        const data = await catalogService.listProducts(filters)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getProductBySlug(req, res, next) {
      try {
        const slug = parseWithSchema(productSlugParamSchema, req.params.slug)
        const data = await catalogService.getProductBySlug(slug)
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },

    async getProductImageContent(req, res, next) {
      try {
        const slug = parseWithSchema(productSlugParamSchema, req.params.slug)
        const imageId = parsePositiveIntId(req.params.imageId, 'image')
        const file = await catalogService.getProductImageContent(slug, imageId)
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Content-Type', file.mimeType)
        res.setHeader('Content-Disposition', `inline; filename="${slug}-${imageId}.${file.ext}"`)
        return res.status(200).send(file.buffer)
      } catch (err) {
        return next(err)
      }
    },

    async listSubsidies(req, res, next) {
      try {
        const data = await catalogService.listSubsidies()
        return res.status(200).json({ success: true, data, meta: { requestId: req.id } })
      } catch (err) {
        return next(err)
      }
    },
  }
}
