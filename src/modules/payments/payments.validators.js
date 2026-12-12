import { z } from 'zod'

export const verifyPaymentSchema = z
  .object({
    orderId: z.coerce.number().int().positive('Order ID is required.'),
    razorpayOrderId: z.string().trim().min(6).max(128),
    razorpayPaymentId: z.string().trim().min(6).max(128),
    razorpaySignature: z.string().trim().min(16).max(256),
  })
  .strict()

export const adminReconcilePaymentSchema = z
  .object({
    action: z.enum(['reconcile', 'mark_needs_review', 'mark_failed']),
    note: z.string().trim().min(5, 'Enter at least 5 characters for the audit note.').max(500),
  })
  .strict()

export const listPaymentExceptionsSchema = z.object({
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum(['all', 'open', 'resolved']).default('all'),
  type: z
    .enum([
      'all',
      'paid_after_cancel',
      'amount_mismatch',
      'currency_mismatch',
      'duplicate_payment',
      'uncertain_initiation',
      'unknown_webhook_payment',
      'webhook_processing_failed',
      'finalization_failed',
    ])
    .default('all'),
})

export const resolvePaymentExceptionSchema = z
  .object({
    resolutionNote: z.string().trim().min(5, 'Resolution note must be at least 5 characters.').max(500),
  })
  .strict()
