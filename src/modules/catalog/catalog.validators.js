import { z } from 'zod'
import { CAPACITY_UNITS, MAX_PRICE_PAISE } from '../products/product.constants.js'

const slugFilterSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(120)
  .regex(/^[a-z0-9-]*$/, 'Invalid slug filter.')
  .optional()
  .default('')

export const catalogProductsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
    q: z.string().trim().max(120).optional().default(''),
    category: slugFilterSchema,
    brand: slugFilterSchema,
    minPricePaise: z.coerce.number().int().min(0).max(MAX_PRICE_PAISE).optional(),
    maxPricePaise: z.coerce.number().int().min(1).max(MAX_PRICE_PAISE).optional(),
    capacityUnit: z.enum(CAPACITY_UNITS).optional(),
    minCapacity: z.coerce.number().positive().max(1000000).optional(),
    maxCapacity: z.coerce.number().positive().max(1000000).optional(),
    inStock: z.enum(['true', 'false', 'all']).default('all'),
    subsidy: z.enum(['true', 'all']).default('all'),
    state: z.string().trim().toUpperCase().max(10).optional().default(''),
    minRating: z.coerce.number().min(1).max(5).optional(),
    specKey: z.string().trim().max(80).optional().default(''),
    specValue: z.string().trim().max(120).optional().default(''),
    sort: z.enum(['latest', 'price_asc', 'price_desc', 'relevance', 'rating_desc']).default('latest'),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.minPricePaise !== undefined && val.maxPricePaise !== undefined && val.minPricePaise > val.maxPricePaise) {
      ctx.addIssue({ code: 'custom', path: ['minPricePaise'], message: 'Minimum price cannot exceed maximum price.' })
    }
    if ((val.minCapacity !== undefined || val.maxCapacity !== undefined) && !val.capacityUnit) {
      ctx.addIssue({ code: 'custom', path: ['capacityUnit'], message: 'Select a capacity unit when filtering by capacity.' })
    }
    if (val.minCapacity !== undefined && val.maxCapacity !== undefined && val.minCapacity > val.maxCapacity) {
      ctx.addIssue({ code: 'custom', path: ['minCapacity'], message: 'Minimum capacity cannot exceed maximum capacity.' })
    }
  })

export const productSlugParamSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(200)
  .regex(/^[a-z0-9-]+$/, 'Invalid product slug.')
