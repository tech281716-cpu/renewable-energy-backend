import { z } from 'zod'

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DB_HOST: z.string().min(1).default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
  DB_NAME: z.string().min(1).default('aminoweb'),
  DB_USER: z.string().min(1).default('aminoweb_app'),
  DB_PASSWORD: z.string().default(''),
  DB_SSL_CA_PATH: z.string().optional(),
  DB_SERVER_PUBLIC_KEY_PATH: z.string().optional(),
  APP_ORIGIN: z.string().url().default('http://127.0.0.1:5173'),
})

export function readEnv(source = process.env) {
  const result = envSchema.safeParse(source)
  if (!result.success) {
    const invalid = result.error.issues.map((issue) => issue.path.join('.')).join(', ')
    throw new Error(`Invalid environment configuration: ${invalid}`)
  }
  return Object.freeze(result.data)
}
