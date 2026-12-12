import { z } from 'zod'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './password.js'

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address.')
  .max(255, 'Email address is too long.')

export const strongPasswordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  .max(MAX_PASSWORD_LENGTH, `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.`)
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter.')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter.')
  .regex(/[0-9]/, 'Password must include at least one digit.')
  .regex(/[^A-Za-z0-9]/, 'Password must include at least one special character.')

const optionalPhoneSchema = z
  .string()
  .trim()
  .regex(/^[+0-9\-\s]{7,20}$/, 'Enter a valid phone number.')
  .optional()
  .or(z.literal(''))
  .transform((val) => (val === '' ? undefined : val))

export const buyerRegisterSchema = z
  .object({
    email: emailSchema,
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(150),
    phone: optionalPhoneSchema,
    password: strongPasswordSchema,
  })
  .strict()

export const sellerRegisterSchema = z
  .object({
    email: emailSchema,
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(150),
    phone: optionalPhoneSchema,
    password: strongPasswordSchema,
    storeName: z.string().trim().min(2, 'Store name must be at least 2 characters.').max(160),
    businessName: z.string().trim().min(2, 'Business name must be at least 2 characters.').max(200),
    businessType: z
      .enum(['proprietorship', 'partnership', 'llp', 'private_limited', 'public_limited', 'other'])
      .default('proprietorship'),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[0-9A-Z]{15}$/, 'GSTIN must be 15 alphanumeric characters.')
      .optional()
      .or(z.literal(''))
      .transform((val) => (val === '' ? undefined : val)),
    stateCode: z.string().trim().toUpperCase().min(2, 'State code is required.').max(10),
    serviceRegion: z.string().trim().max(160).optional(),
    supportEmail: emailSchema.optional().or(z.literal('')).transform((val) => (val === '' ? undefined : val)),
    supportPhone: optionalPhoneSchema,
  })
  .strict()

export const loginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, 'Password is required.').max(MAX_PASSWORD_LENGTH),
    portal: z.enum(['buyer', 'seller', 'admin']).default('buyer'),
  })
  .strict()

export function parseWithSchema(schema, payload) {
  const result = schema.safeParse(payload)
  if (!result.success) {
    const fieldErrors = {}
    for (const issue of result.error.issues) {
      const key = issue.path.length > 0 ? issue.path.join('.') : '_root'
      if (!fieldErrors[key]) fieldErrors[key] = issue.message
    }
    const err = new Error('Validation failed')
    err.status = 422
    err.code = 'validation_error'
    err.publicMessage = 'Please check the highlighted fields.'
    err.fieldErrors = fieldErrors
    throw err
  }
  return result.data
}
