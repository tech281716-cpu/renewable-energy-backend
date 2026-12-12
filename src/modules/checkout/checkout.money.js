import crypto from 'node:crypto'

export function assertSafeNonNegativeInt(value, label = 'amount') {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid integer paise for ${label}: ${value}`)
  }
  return value
}

export function assertSafePositiveInt(value, label = 'amount') {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid positive integer for ${label}: ${value}`)
  }
  return value
}

export function computeLineTotalPaise(unitPricePaise, quantity) {
  const unit = BigInt(assertSafePositiveInt(Number(unitPricePaise), 'unitPricePaise'))
  const qty = BigInt(assertSafePositiveInt(Number(quantity), 'quantity'))
  const total = unit * qty
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Line total exceeds safe integer range.')
  }
  return Number(total)
}

export function computeCommissionPaise(sellerItemSubtotalPaise, commissionBps) {
  const sub = BigInt(assertSafeNonNegativeInt(Number(sellerItemSubtotalPaise), 'sellerItemSubtotalPaise'))
  const bps = BigInt(assertSafeNonNegativeInt(Number(commissionBps), 'commissionBps'))
  if (bps > 10000n) {
    throw new Error(`Invalid commissionBps > 10000: ${commissionBps}`)
  }
  // Deterministic half-up integer rounding in paise
  const commission = (sub * bps + 5000n) / 10000n
  const earning = sub - commission
  return {
    commissionPaise: Number(commission),
    sellerEarningPaise: Number(earning),
  }
}

export function computePreviewToken({ buyerId, addressId, items, grandTotalPaise }) {
  const canonical = items
    .map((it) => ({
      productId: Number(it.productId),
      sellerId: Number(it.sellerId),
      quantity: Number(it.quantity),
      unitPricePaise: Number(it.unitPricePaise),
    }))
    .sort((a, b) => a.productId - b.productId)

  const payload = JSON.stringify({
    buyerId: Number(buyerId),
    addressId: Number(addressId),
    grandTotalPaise: Number(grandTotalPaise),
    items: canonical,
  })
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex')
}
