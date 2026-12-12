import {
  deleteWishlistItem,
  findVisibleProductForWishlist,
  hasWishlistsTable,
  insertWishlistItem,
  listBuyerWishlistItems,
} from './wishlist.repository.js'

function createError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

export function createWishlistService(pool) {
  return {
    async listWishlist(buyerId) {
      const available = await hasWishlistsTable(pool)
      if (!available) {
        return { items: [], productIds: [], tableAvailable: false }
      }
      const items = await listBuyerWishlistItems(pool, buyerId)
      return {
        items,
        productIds: items.map((item) => item.productId),
        tableAvailable: true,
      }
    },

    async addProduct(buyerId, productId) {
      const product = await findVisibleProductForWishlist(pool, productId)
      if (!product) {
        throw createError(404, 'product_not_found', 'Product not found or unavailable.')
      }
      const { inserted } = await insertWishlistItem(pool, buyerId, productId)
      return {
        added: inserted,
        alreadySaved: !inserted,
        productId: product.id,
        slug: product.slug,
      }
    },

    async removeProduct(buyerId, productId) {
      const removed = await deleteWishlistItem(pool, buyerId, productId)
      return {
        removed,
        productId,
      }
    },
  }
}
