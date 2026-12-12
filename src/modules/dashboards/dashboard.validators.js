import { z } from 'zod'

export const dashboardRangeQuerySchema = z.object({
  range: z.enum(['7d', '30d', '90d']).default('30d'),
  limit: z.coerce.number().int().min(1).max(50).default(10),
})

const RANGE_TO_DAYS = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
}

export function resolveRangeDays(range) {
  return RANGE_TO_DAYS[range] || 30
}
