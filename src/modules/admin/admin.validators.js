import { z } from 'zod'

export const adminUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  q: z.string().trim().max(120).optional().default(''),
  role: z.enum(['all', 'buyer', 'seller', 'admin']).default('all'),
  status: z.enum(['all', 'active', 'suspended']).default('all'),
})

export const updateUserStatusSchema = z
  .object({
    status: z.enum(['active', 'suspended']),
    reason: z.string().trim().min(3, 'Provide a clear reason (min 3 characters).').max(500),
  })
  .strict()

export const adminSellersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  q: z.string().trim().max(120).optional().default(''),
  kycStatus: z
    .enum(['all', 'draft', 'submitted', 'under_review', 'approved', 'needs_info', 'rejected', 'suspended'])
    .default('all'),
})

export const adminProductsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  q: z.string().trim().max(120).optional().default(''),
  status: z.enum(['all', 'draft', 'pending_review', 'approved', 'rejected', 'archived']).default('all'),
})

const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const categoryCreateSchema = z
  .object({
    name: z.string().trim().min(2, 'Category name must be at least 2 characters.').max(120),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(slugRegex, 'Slug must contain lowercase letters, numbers, and hyphens only.')
      .max(120)
      .optional(),
    description: z.string().trim().max(500).optional().nullable(),
    sortOrder: z.coerce.number().int().min(0).max(9999).default(0),
    active: z.boolean().default(true),
  })
  .strict()

export const categoryUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    slug: z.string().trim().toLowerCase().regex(slugRegex, 'Invalid slug format.').max(120).optional(),
    description: z.string().trim().max(500).optional().nullable(),
    sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'At least one field must be provided.' })

export const brandCreateSchema = z
  .object({
    name: z.string().trim().min(2, 'Brand name must be at least 2 characters.').max(120),
    slug: z.string().trim().toLowerCase().regex(slugRegex, 'Invalid slug format.').max(120).optional(),
    active: z.boolean().default(true),
  })
  .strict()

export const brandUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    slug: z.string().trim().toLowerCase().regex(slugRegex, 'Invalid slug format.').max(120).optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'At least one field must be provided.' })

const httpsUrlSchema = z
  .string()
  .trim()
  .url('Enter a valid HTTPS URL.')
  .refine((val) => val.startsWith('https://'), 'Official URL must use https://')

export const subsidyCreateSchema = z
  .object({
    name: z.string().trim().min(3).max(200),
    slug: z.string().trim().toLowerCase().regex(slugRegex, 'Invalid slug format.').max(160).optional(),
    authority: z.string().trim().min(2).max(200),
    summary: z.string().trim().min(10).max(2000),
    eligibility: z.string().trim().min(5).max(2000),
    amountText: z.string().trim().min(2).max(255),
    officialUrl: httpsUrlSchema,
    lastVerifiedAt: z.string().trim().min(4),
    active: z.boolean().default(true),
    stateCodes: z.array(z.string().trim().toUpperCase().min(2).max(10)).max(40).default([]),
  })
  .strict()

export const subsidyUpdateSchema = subsidyCreateSchema
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'At least one field must be provided.' })

export const adminAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(15),
  action: z.string().trim().max(120).optional().default(''),
  from: z.string().trim().max(32).optional().default(''),
  to: z.string().trim().max(32).optional().default(''),
})

export const updateAdminSettingsSchema = z
  .object({
    defaultCommissionBps: z.coerce.number().int().min(0, 'Commission bps must be 0–10000.').max(10000, 'Commission bps must be 0–10000.'),
  })
  .strict()

export const adminApproveSellerSchema = z
  .object({
    note: z.string().trim().max(500).optional().nullable(),
    expectedSubmissionVersion: z.coerce.number().int().positive('Expected KYC submission version is required.'),
    categoryDecisions: z
      .array(
        z
          .object({
            categoryId: z.coerce.number().int().positive(),
            decision: z.enum(['approved', 'rejected']),
            reason: z.string().trim().max(500).optional().nullable(),
          })
          .strict(),
      )
      .min(1, 'At least one category decision is required.'),
  })
  .strict()

export const adminSellerDecisionReasonSchema = z
  .object({
    reason: z.string().trim().min(5, 'Provide a clear reason (min 5 characters).').max(500),
    expectedSubmissionVersion: z.coerce.number().int().positive().optional(),
  })
  .strict()

export const adminCategoryRequestsQuerySchema = z.object({
  status: z.enum(['all', 'pending', 'approved', 'rejected', 'superseded']).default('all'),
  requestType: z.enum(['all', 'initial', 'additional']).default('all'),
  q: z.string().trim().max(120).optional().default(''),
})

export const adminApproveCategoryRequestSchema = z
  .object({
    note: z.string().trim().max(500).optional().nullable(),
  })
  .strict()

export const adminDecisionReasonOnlySchema = z
  .object({
    reason: z.string().trim().min(5, 'Provide a clear reason (min 5 characters).').max(500),
  })
  .strict()

export const adminApproveProductSchema = z
  .object({
    note: z.string().trim().max(500).optional().nullable(),
    expectedUpdatedAt: z.string().trim().max(64).optional(),
  })
  .strict()

export const adminProductDecisionReasonSchema = z
  .object({
    reason: z.string().trim().min(5, 'Provide a clear reason (min 5 characters).').max(500),
    expectedUpdatedAt: z.string().trim().max(64).optional(),
  })
  .strict()

export const adminSubsidyReviewSchema = z
  .object({
    reviewStatus: z.enum(['approved', 'rejected']),
    reviewNote: z.string().trim().max(500).optional().nullable(),
  })
  .strict()
