import { describe, expect, it } from 'vitest'
import { deriveParentFulfilmentStatus } from '../../src/modules/orders/fulfilment-state-machine.js'

describe('deriveParentFulfilmentStatus', () => {
  it('returns awaiting_payment for empty or missing sub-orders', () => {
    expect(deriveParentFulfilmentStatus([])).toBe('awaiting_payment')
    expect(deriveParentFulfilmentStatus(null)).toBe('awaiting_payment')
  })

  it('returns the exact status for single-seller orders', () => {
    for (const status of ['awaiting_payment', 'placed', 'accepted', 'packed', 'shipped', 'delivered', 'completed', 'cancelled']) {
      expect(deriveParentFulfilmentStatus([status])).toBe(status)
      expect(deriveParentFulfilmentStatus([{ status }])).toBe(status)
    }
  })

  it('derives accurate multi-seller parent status across partial fulfilment and cancellation', () => {
    expect(deriveParentFulfilmentStatus(['placed', 'placed'])).toBe('placed')
    expect(deriveParentFulfilmentStatus(['accepted', 'placed'])).toBe('in_progress')
    expect(deriveParentFulfilmentStatus(['packed', 'placed'])).toBe('in_progress')
    expect(deriveParentFulfilmentStatus(['shipped', 'placed'])).toBe('partially_shipped')
    expect(deriveParentFulfilmentStatus(['delivered', 'placed'])).toBe('partially_delivered')
    expect(deriveParentFulfilmentStatus(['completed', 'placed'])).toBe('partially_delivered')
    expect(deriveParentFulfilmentStatus(['completed', 'cancelled'])).toBe('partially_completed')
    expect(deriveParentFulfilmentStatus(['cancelled', 'cancelled'])).toBe('cancelled')
    expect(deriveParentFulfilmentStatus(['completed', 'completed'])).toBe('completed')
  })

  it('normalizes sub-order objects defensively without falling back to awaiting_payment', () => {
    expect(deriveParentFulfilmentStatus([{ status: 'completed' }, { status: 'placed' }])).toBe('partially_delivered')
    expect(deriveParentFulfilmentStatus([{ status: 'accepted' }, { status: 'placed' }])).toBe('in_progress')
  })
})
