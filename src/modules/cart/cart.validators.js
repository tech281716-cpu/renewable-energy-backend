import { z } from 'zod'

export const MAX_CART_LINE_QTY = 100
export const MAX_CART_LINES = 50

export const addCartItemSchema = z
  .object({
    productId: z.coerce.number().int().positive('Select a valid product.'),
    quantity: z
      .number({ invalid_type_error: 'Quantity must be a whole number.' })
      .int('Quantity must be a whole number.')
      .min(1, 'Quantity must be at least 1.')
      .max(MAX_CART_LINE_QTY, `Maximum ${MAX_CART_LINE_QTY} units per item.`),
  })
  .strict()

export const updateCartItemSchema = z
  .object({
    quantity: z
      .number({ invalid_type_error: 'Quantity must be a whole number.' })
      .int('Quantity must be a whole number.')
      .min(1, 'Quantity must be at least 1.')
      .max(MAX_CART_LINE_QTY, `Maximum ${MAX_CART_LINE_QTY} units per item.`),
  })
  .strict()
