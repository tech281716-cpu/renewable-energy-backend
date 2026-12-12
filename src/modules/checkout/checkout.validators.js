import { z } from 'zod'

export const checkoutPreviewSchema = z
  .object({
    addressId: z.coerce.number().int().positive('Select a valid delivery address.'),
  })
  .strict()

export const checkoutConfirmSchema = z
  .object({
    addressId: z.coerce.number().int().positive('Select a valid delivery address.'),
    idempotencyKey: z
      .string()
      .trim()
      .min(8, 'Idempotency key must be at least 8 characters.')
      .max(128, 'Idempotency key must not exceed 128 characters.')
      .regex(/^[A-Za-z0-9_.:-]+$/, 'Idempotency key contains unsupported characters.'),
    previewToken: z
      .string()
      .trim()
      .min(16, 'Checkout preview token is required.')
      .max(128, 'Checkout preview token is invalid.'),
  })
  .strict()
