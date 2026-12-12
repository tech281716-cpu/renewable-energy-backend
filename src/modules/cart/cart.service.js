import { evaluateProductPurchaseEligibility } from '../products/product-eligibility.js'
import {
  clearBuyerCartItems,
  countCartLines,
  deleteOwnedCartItem,
  ensureCartForBuyer,
  loadHydratedCart,
  lockCartItemForUpdate,
  lockOwnedCartItemById,
  lockProductForCartValidation,
} from './cart.repository.js'
import { MAX_CART_LINES, MAX_CART_LINE_QTY } from './cart.validators.js'

function createError(status, code, publicMessage) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  return err
}

async function withTransaction(pool, work) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const result = await work(conn)
    await conn.commit()
    return result
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

export function createCartService(pool) {
  return {
    async getCart(buyerId) {
      return loadHydratedCart(pool, buyerId)
    },

    async addItem(buyerId, { productId, quantity }) {
      await withTransaction(pool, async (conn) => {
        const product = await lockProductForCartValidation(conn, productId)
        if (!product) {
          throw createError(404, 'product_not_found', 'Product not found.')
        }

        const eligibility = evaluateProductPurchaseEligibility(product)
        if (!eligibility.isVisible) {
          throw createError(422, 'product_unavailable', 'This product is not currently available for purchase.')
        }
        if (eligibility.availableQty <= 0) {
          throw createError(409, 'out_of_stock', 'This product is currently out of stock.')
        }
        if (!eligibility.isPurchasable) {
          throw createError(422, 'product_unavailable', 'This product cannot be added to cart.')
        }

        const cartId = await ensureCartForBuyer(conn, buyerId)
        const existing = await lockCartItemForUpdate(conn, cartId, product.id)

        if (!existing) {
          const lineCount = await countCartLines(conn, cartId)
          if (lineCount >= MAX_CART_LINES) {
            throw createError(422, 'cart_limit_exceeded', `Maximum ${MAX_CART_LINES} distinct items allowed in cart.`)
          }
        }

        const nextQty = (existing ? Number(existing.quantity) : 0) + quantity
        if (nextQty > MAX_CART_LINE_QTY) {
          throw createError(422, 'quantity_limit_exceeded', `Maximum ${MAX_CART_LINE_QTY} units allowed per product.`)
        }
        if (nextQty > eligibility.availableQty) {
          throw createError(
            409,
            'insufficient_stock',
            `Only ${eligibility.availableQty} unit(s) available in stock.`,
          )
        }

        if (existing) {
          await conn.execute('UPDATE cart_items SET quantity = ? WHERE id = ?', [nextQty, existing.id])
        } else {
          await conn.execute('INSERT INTO cart_items (cart_id, product_id, quantity) VALUES (?, ?, ?)', [
            cartId,
            product.id,
            nextQty,
          ])
        }
      })

      return loadHydratedCart(pool, buyerId)
    },

    async updateItemQuantity(buyerId, itemId, { quantity }) {
      await withTransaction(pool, async (conn) => {
        const owned = await lockOwnedCartItemById(conn, buyerId, itemId)
        if (!owned) {
          throw createError(404, 'cart_item_not_found', 'Cart item not found.')
        }

        const product = await lockProductForCartValidation(conn, owned.productId)
        if (!product) {
          throw createError(404, 'product_not_found', 'Product not found.')
        }

        const eligibility = evaluateProductPurchaseEligibility(product)
        if (!eligibility.isVisible) {
          throw createError(422, 'product_unavailable', 'This product is no longer publicly available.')
        }
        if (eligibility.availableQty <= 0) {
          throw createError(409, 'out_of_stock', 'This product is currently out of stock.')
        }
        if (quantity > eligibility.availableQty) {
          throw createError(
            409,
            'insufficient_stock',
            `Only ${eligibility.availableQty} unit(s) available in stock.`,
          )
        }

        await conn.execute('UPDATE cart_items SET quantity = ? WHERE id = ?', [quantity, owned.id])
      })

      return loadHydratedCart(pool, buyerId)
    },

    async removeItem(buyerId, itemId) {
      const deleted = await deleteOwnedCartItem(pool, buyerId, itemId)
      if (!deleted) {
        throw createError(404, 'cart_item_not_found', 'Cart item not found.')
      }
      return loadHydratedCart(pool, buyerId)
    },

    async clearCart(buyerId) {
      await clearBuyerCartItems(pool, buyerId)
      return loadHydratedCart(pool, buyerId)
    },
  }
}
