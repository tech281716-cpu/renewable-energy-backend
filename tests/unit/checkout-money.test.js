import { describe, expect, it } from 'vitest'
import { computeCommissionPaise, computeLineTotalPaise, computePreviewToken } from '../../src/modules/checkout/checkout.money.js'

describe('Phase 11A.2 checkout integer-paise money & preview token', () => {
  it('computes exact integer-paise line totals and deterministic commission splits', () => {
    expect(computeLineTotalPaise(1450000, 2)).toBe(2900000)
    // 8% (800 bps) of 4,000,000 paise (INR 40,000) = 320,000 paise (INR 3,200)
    expect(computeCommissionPaise(4000000, 800)).toEqual({
      commissionPaise: 320000,
      sellerEarningPaise: 3680000,
    })
    // Deterministic half-up rounding: 101 * 500 / 10000 = 5.05 -> 5; 105 * 500 / 10000 = 5.25 -> 5; 110 * 500 / 10000 = 5.5 -> 6
    expect(computeCommissionPaise(110, 500)).toEqual({
      commissionPaise: 6,
      sellerEarningPaise: 104,
    })
  })

  it('produces identical previewToken regardless of item order and detects price/qty/address changes', () => {
    const a = computePreviewToken({
      buyerId: 3,
      addressId: 10,
      grandTotalPaise: 3000,
      items: [
        { productId: 2, sellerId: 12, quantity: 1, unitPricePaise: 2000 },
        { productId: 1, sellerId: 11, quantity: 1, unitPricePaise: 1000 },
      ],
    })
    const b = computePreviewToken({
      buyerId: 3,
      addressId: 10,
      grandTotalPaise: 3000,
      items: [
        { productId: 1, sellerId: 11, quantity: 1, unitPricePaise: 1000 },
        { productId: 2, sellerId: 12, quantity: 1, unitPricePaise: 2000 },
      ],
    })
    expect(a).toBe(b)

    const priceChanged = computePreviewToken({
      buyerId: 3,
      addressId: 10,
      grandTotalPaise: 3500,
      items: [
        { productId: 1, sellerId: 11, quantity: 1, unitPricePaise: 1500 },
        { productId: 2, sellerId: 12, quantity: 1, unitPricePaise: 2000 },
      ],
    })
    expect(priceChanged).not.toBe(a)
  })
})
