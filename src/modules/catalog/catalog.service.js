import { detectSafeProductImageSignature } from '../../services/storage/private-storage.js'
import {
  findPublicProductBySlug,
  findPublicProductImage,
  listPublicBrands,
  listPublicCategories,
  listPublicProductsPaginated,
  listPublicSubsidies,
} from './catalog.repository.js'

function createError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

export function createCatalogService(pool, { storage }) {
  return {
    async listCategories() {
      return { items: await listPublicCategories(pool) }
    },

    async listBrands() {
      return { items: await listPublicBrands(pool) }
    },

    async listProducts(filters) {
      return listPublicProductsPaginated(pool, filters)
    },

    async getProductBySlug(slug) {
      const product = await findPublicProductBySlug(pool, slug)
      if (!product) {
        throw createError(404, 'product_not_found', 'Product not found.')
      }
      return product
    },

    async getProductImageContent(slug, imageId) {
      const img = await findPublicProductImage(pool, slug, imageId)
      if (!img) {
        throw createError(404, 'image_not_found', 'Product image not found.')
      }
      const buffer = await storage.readDocument(img.objectKey)
      const detected = detectSafeProductImageSignature(buffer)
      if (!detected) {
        throw createError(404, 'image_not_found', 'Product image not found.')
      }
      return {
        buffer,
        mimeType: detected.mimeType,
        ext: detected.ext,
      }
    },

    async listSubsidies() {
      return { items: await listPublicSubsidies(pool) }
    },
  }
}
