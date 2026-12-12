export const SELLER_TRANSITIONS = {
  placed: new Set(['accepted', 'cancelled']),
  accepted: new Set(['packed']),
  packed: new Set(['shipped']),
  shipped: new Set(['delivered']),
}

export const BUYER_TRANSITIONS = {
  delivered: new Set(['completed']),
}

export const ADMIN_OVERRIDE_TRANSITIONS = {
  placed: new Set(['cancelled']),
  accepted: new Set(['cancelled']),
  packed: new Set(['cancelled']),
  shipped: new Set(['delivered']),
  delivered: new Set(['completed']),
}

export const SYSTEM_TRANSITIONS = {
  delivered: new Set(['completed']),
}

export function assertAllowedTransition(role, fromStatus, toStatus) {
  const map =
    role === 'seller'
      ? SELLER_TRANSITIONS
      : role === 'buyer'
        ? BUYER_TRANSITIONS
        : role === 'admin'
          ? ADMIN_OVERRIDE_TRANSITIONS
          : role === 'system'
            ? SYSTEM_TRANSITIONS
            : null

  if (!map || !map[fromStatus] || !map[fromStatus].has(toStatus)) {
    const err = new Error(`Illegal fulfilment transition for ${role}: '${fromStatus}' -> '${toStatus}'.`)
    err.status = 409
    err.code = 'invalid_fulfilment_transition'
    throw err
  }
}

export function deriveParentFulfilmentStatus(suborderStatuses) {
  if (!Array.isArray(suborderStatuses) || suborderStatuses.length === 0) return 'awaiting_payment'
  const statuses = suborderStatuses
    .map((item) => (typeof item === 'string' ? item : item?.status))
    .filter(Boolean)
  if (statuses.length === 0) return 'awaiting_payment'
  const set = new Set(statuses)
  if (set.size === 1) return statuses[0]
  if (statuses.every((s) => s === 'completed' || s === 'cancelled')) {
    return set.has('completed') ? 'partially_completed' : 'cancelled'
  }
  if (set.has('delivered') || set.has('completed')) return 'partially_delivered'
  if (set.has('shipped')) return 'partially_shipped'
  if (set.has('accepted') || set.has('packed')) return 'in_progress'
  if (set.has('placed')) return 'placed'
  return 'awaiting_payment'
}
