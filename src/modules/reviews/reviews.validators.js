import { z } from 'zod'

export const reviewInputSchema = z
  .object({
    rating: z.coerce.number().int().min(1, 'Rating must be between 1 and 5.').max(5, 'Rating must be between 1 and 5.'),
    title: z
      .string()
      .trim()
      .max(160, 'Review title must be at most 160 characters.')
      .optional()
      .nullable()
      .transform((val) => (val === '' || val === undefined ? null : val)),
    comment: z
      .string()
      .trim()
      .max(1500, 'Review comment must be at most 1500 characters.')
      .optional()
      .nullable()
      .transform((val) => (val === '' || val === undefined ? null : val)),
  })
  .strict()

export const adminReviewListQuerySchema = z
  .object({
    status: z.enum(['all', 'published', 'hidden']).default('all'),
    q: z.string().trim().max(120).optional().default(''),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict()

export const adminModerateReviewSchema = z
  .object({
    status: z.enum(['published', 'hidden']),
    moderationNote: z
      .string()
      .trim()
      .max(500, 'Moderation note must be at most 500 characters.')
      .optional()
      .nullable()
      .transform((val) => (val === '' || val === undefined ? null : val)),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.status === 'hidden' && (!val.moderationNote || val.moderationNote.length < 3)) {
      ctx.addIssue({
        code: 'custom',
        path: ['moderationNote'],
        message: 'Provide a moderation note (at least 3 characters) when hiding a review.',
      })
    }
  })
