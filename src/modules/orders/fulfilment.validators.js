import { z } from 'zod'

export const rejectSuborderSchema = z
  .object({
    reason: z.string().trim().min(5, 'Rejection reason must be at least 5 characters.').max(500),
  })
  .strict()

export const shipSuborderSchema = z
  .object({
    courier: z.string().trim().min(2, 'Courier name is required.').max(120),
    trackingNumber: z.string().trim().min(3, 'Tracking number is required.').max(120),
  })
  .strict()

export const optionalNoteSchema = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .strict()

export const adminOverrideSchema = z
  .object({
    toStatus: z.enum(['cancelled', 'delivered', 'completed']),
    reason: z.string().trim().min(5, 'Admin override reason must be at least 5 characters.').max(500),
  })
  .strict()
