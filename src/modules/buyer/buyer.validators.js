import { z } from 'zod'
import { strongPasswordSchema } from '../auth/auth.validators.js'
import { MAX_PASSWORD_LENGTH } from '../auth/password.js'

const optionalPhoneSchema = z
  .string()
  .trim()
  .regex(/^[+0-9\-\s]{7,20}$/, 'Enter a valid phone number.')
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((val) => (val === '' || val === undefined ? null : val))

export const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(150),
    phone: optionalPhoneSchema,
  })
  .strict()

const baseAddressObject = {
  label: z
    .string()
    .trim()
    .max(60)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((val) => (val === '' || val === undefined ? null : val)),
  recipientName: z.string().trim().min(2, 'Recipient name must be at least 2 characters.').max(150),
  phone: z.string().trim().regex(/^[+0-9\-\s]{7,20}$/, 'Enter a valid phone number.'),
  line1: z.string().trim().min(4, 'Address line 1 must be at least 4 characters.').max(255),
  line2: z
    .string()
    .trim()
    .max(255)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((val) => (val === '' || val === undefined ? null : val)),
  city: z.string().trim().min(2, 'City is required.').max(120),
  stateCode: z.string().trim().toUpperCase().min(2, 'State code is required.').max(10),
  pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit Indian PIN code.'),
  isDefault: z.boolean().optional().default(false),
}

export const addressCreateSchema = z.object(baseAddressObject).strict()

export const addressUpdateSchema = z
  .object({
    ...baseAddressObject,
    recipientName: baseAddressObject.recipientName.optional(),
    phone: baseAddressObject.phone.optional(),
    line1: baseAddressObject.line1.optional(),
    city: baseAddressObject.city.optional(),
    stateCode: baseAddressObject.stateCode.optional(),
    pincode: baseAddressObject.pincode.optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, { message: 'At least one field must be provided.' })

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.').max(MAX_PASSWORD_LENGTH),
    newPassword: strongPasswordSchema,
  })
  .strict()

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
})

export function parsePositiveIntId(rawId, label = 'resource') {
  const num = Number(rawId)
  if (!Number.isInteger(num) || num <= 0) {
    const err = new Error(`Invalid ${label} ID`)
    err.status = 400
    err.code = 'invalid_id'
    err.publicMessage = `Invalid ${label} identifier.`
    throw err
  }
  return num
}
