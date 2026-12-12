import { describe, expect, it, vi } from 'vitest'
import { createPaymentsService } from '../../src/modules/payments/payments.service.js'

describe('reconcilePendingPayments lease unwrapping', () => {
  it('returns skippedDueToLease=true when GET_LOCK returns 0 and unwraps summary when GET_LOCK returns 1', async () => {
    const conn = {
      query: vi
        .fn()
        .mockResolvedValueOnce([[{ acquired: 0 }]])
        .mockResolvedValueOnce([[{ acquired: 1 }]])
        .mockResolvedValueOnce([[]]),
      release: vi.fn(),
    }
    const pool = {
      getConnection: vi.fn(async () => conn),
      query: vi.fn(async () => [[]]),
    }

    const svc = createPaymentsService(pool, {
      env: {
        PAYMENT_PROVIDER: 'razorpay',
        PAYMENT_MODE: 'test',
        RAZORPAY_KEY_ID: 'rzp_test_unit',
        RAZORPAY_KEY_SECRET: 'secret_unit',
        RAZORPAY_WEBHOOK_SECRET: 'whsec_unit',
      },
      adapterFactory: () => ({ fetchOrderPayments: vi.fn(async () => ({ items: [] })) }),
    })

    const skipped = await svc.reconcilePendingPayments({ minAgeMinutes: 15 })
    expect(skipped).toEqual({
      skippedDueToLease: true,
      checked: 0,
      finalized: 0,
      alreadyPaid: 0,
      needsReview: 0,
      recovered: 0,
      pending: 0,
    })

    const acquired = await svc.reconcilePendingPayments({ minAgeMinutes: 15 })
    expect(acquired).toEqual({
      checked: 0,
      finalized: 0,
      alreadyPaid: 0,
      needsReview: 0,
      recovered: 0,
      pending: 0,
    })
  })
})
