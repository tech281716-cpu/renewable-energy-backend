import { describe, expect, it } from 'vitest'
import { buildIstDateKeys, fillIstDailySeries } from '../../src/modules/dashboards/dashboard.sql.js'

describe('dashboard Asia/Kolkata day series bucketing', () => {
  it('builds exact IST date keys for 7d and fills missing days with zeros', () => {
    // 2026-12-09T20:00:00Z is 2026-12-10T01:30:00+05:30 in Asia/Kolkata
    const anchor = new Date('2026-12-09T20:00:00.000Z')
    const keys = buildIstDateKeys(7, anchor)
    expect(keys).toEqual([
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
    ])

    const filled = fillIstDailySeries(
      [{ date: '2026-12-06', ordersCount: 2, gmvPaise: 50000 }],
      7,
      (date) => ({ date, ordersCount: 0, gmvPaise: 0 }),
      (r) => ({ date: r.date, ordersCount: r.ordersCount, gmvPaise: r.gmvPaise }),
      anchor,
    )

    expect(filled).toHaveLength(7)
    expect(filled[0]).toEqual({ date: '2026-12-04', ordersCount: 0, gmvPaise: 0 })
    expect(filled[2]).toEqual({ date: '2026-12-06', ordersCount: 2, gmvPaise: 50000 })
    expect(filled[6]).toEqual({ date: '2026-12-10', ordersCount: 0, gmvPaise: 0 })
  })
})
