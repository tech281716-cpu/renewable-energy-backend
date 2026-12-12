import { z } from 'zod'
import { emailSchema } from '../auth/auth.validators.js'
import { CAPACITY_UNITS, MAX_PRICE_PAISE, MAX_STOCK_ON_HAND } from '../products/product.constants.js'

const optionalPhoneSchema = z
  .string()
  .trim()
  .regex(/^[+0-9\-\s]{7,20}$/, 'Enter a valid phone number.')
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((val) => (val === '' || val === undefined ? null : val))

export const updateSellerProfileSchema = z
  .object({
    storeName: z.string().trim().min(2, 'Store name must be at least 2 characters.').max(160),
    serviceRegion: z
      .string()
      .trim()
      .max(160)
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((val) => (val === '' || val === undefined ? null : val)),
    supportEmail: emailSchema
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((val) => (val === '' || val === undefined ? null : val)),
    supportPhone: optionalPhoneSchema,
  })
  .strict()

export const sellerProductListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  status: z.enum(['all', 'draft', 'pending_review', 'approved', 'rejected', 'archived']).default('all'),
  q: z.string().trim().max(120).optional().default(''),
})

export const updateSellerVerificationBusinessSchema = z
  .object({
    storeName: z.string().trim().min(2, 'Store name must be at least 2 characters.').max(160),
    businessName: z.string().trim().min(2, 'Legal business name must be at least 2 characters.').max(200),
    businessType: z.enum(['proprietorship', 'partnership', 'llp', 'private_limited', 'public_limited', 'other']),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[0-9A-Z]{15}$/, 'GSTIN must be 15 alphanumeric characters.')
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((val) => (val === '' || val === undefined ? null : val)),
    stateCode: z.string().trim().toUpperCase().min(2, 'State code is required.').max(10),
    serviceRegion: z.string().trim().min(2, 'Business address / service region is required.').max(160),
    supportEmail: emailSchema,
    supportPhone: z.string().trim().regex(/^[+0-9\-\s]{7,20}$/, 'Enter a valid business phone number.'),
  })
  .strict()

export const kycDocumentUploadFieldsSchema = z
  .object({
    docType: z.enum(['gst_certificate', 'pan_card', 'cancelled_cheque', 'address_proof', 'installer_certificate', 'other']),
  })
  .strict()

export const submitSellerVerificationSchema = z
  .object({
    categoryIds: z
      .array(z.coerce.number().int().positive('Select valid categories.'))
      .min(1, 'Select at least one product category.')
      .max(50),
  })
  .strict()

export const createSellerCategoryRequestSchema = z
  .object({
    categoryId: z.coerce.number().int().positive('Select a valid category.'),
    reason: z.string().trim().min(5, 'Provide a clear reason (min 5 characters).').max(500),
  })
  .strict()

const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const optionalShortSummarySchema = z
  .string()
  .trim()
  .max(400)
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((val) => (val === '' || val === undefined ? null : val))

const optionalCapacityValueSchema = z
  .union([z.number().positive().max(1000000), z.null()])
  .optional()
  .transform((val) => (val === undefined ? undefined : val))

const optionalCapacityUnitSchema = z
  .union([z.enum(CAPACITY_UNITS), z.null(), z.literal('')])
  .optional()
  .transform((val) => (val === '' ? null : val))

export const createSellerProductSchema = z
  .object({
    title: z.string().trim().min(3, 'Product title must be at least 3 characters.').max(220),
    sku: z.string().trim().toUpperCase().min(2, 'SKU must be at least 2 characters.').max(80),
    slug: z.string().trim().toLowerCase().regex(slugRegex, 'Slug must use lowercase letters, numbers, and hyphens only.').max(200).optional(),
    categoryId: z.coerce.number().int().positive('Select a valid category.'),
    brandId: z.coerce.number().int().positive().optional().nullable(),
    shortSummary: optionalShortSummarySchema,
    description: z.string().trim().min(20, 'Description must be at least 20 characters.').max(8000),
    pricePaise: z.number().int('Price must be integer paise.').min(1, 'Price must be positive.').max(MAX_PRICE_PAISE),
    stockOnHand: z.number().int('Stock must be a whole number.').min(0, 'Stock cannot be negative.').max(MAX_STOCK_ON_HAND).default(0),
    warrantyMonths: z.coerce.number().int().min(0).max(600).default(12),
    capacityValue: optionalCapacityValueSchema,
    capacityUnit: optionalCapacityUnitSchema,
  })
  .strict()

export const updateSellerProductSchema = z
  .object({
    title: z.string().trim().min(3).max(220).optional(),
    sku: z.string().trim().toUpperCase().min(2).max(80).optional(),
    categoryId: z.coerce.number().int().positive().optional(),
    brandId: z.coerce.number().int().positive().nullable().optional(),
    shortSummary: optionalShortSummarySchema,
    description: z.string().trim().min(20).max(8000).optional(),
    pricePaise: z.number().int('Price must be integer paise.').min(1, 'Price must be positive.').max(MAX_PRICE_PAISE).optional(),
    warrantyMonths: z.coerce.number().int().min(0).max(600).optional(),
    capacityValue: optionalCapacityValueSchema,
    capacityUnit: optionalCapacityUnitSchema,
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'At least one field must be provided.' })

export const updateProductStockSchema = z
  .object({
    stockOnHand: z.number().int('Stock must be a whole number.').min(0, 'Stock cannot be negative.').max(MAX_STOCK_ON_HAND),
    note: z.string().trim().max(300).optional(),
  })
  .strict()

export const upsertProductSpecSchema = z
  .object({
    specKey: z.string().trim().min(2, 'Specification name is required.').max(100),
    specValue: z.string().trim().min(1, 'Specification value is required.').max(255),
    unit: z
      .string()
      .trim()
      .max(40)
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((val) => (val === '' || val === undefined ? null : val)),
    sortOrder: z.coerce.number().int().min(0).max(999).default(0),
  })
  .strict()

export const productImageUploadFieldsSchema = z
  .object({
    altText: z.string().trim().max(255).optional().default(''),
    isPrimary: z.enum(['true', 'false']).optional().default('false'),
  })
  .strict()

export const updateProductImageSchema = z
  .object({
    altText: z.string().trim().max(255).optional(),
    sortOrder: z.coerce.number().int().min(0).max(999).optional(),
    isPrimary: z.boolean().optional(),
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'At least one image field must be provided.' })

export const proposeProductSubsidySchema = z
  .object({
    schemeId: z.coerce.number().int().positive('Select a valid subsidy scheme.'),
  })
  .strict()

