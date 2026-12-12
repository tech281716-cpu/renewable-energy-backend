export async function findOrderForPaymentForUpdate(conn, orderId, buyerId = null) {
  const where = buyerId ? 'WHERE id = ? AND buyer_id = ?' : 'WHERE id = ?'
  const params = buyerId ? [orderId, buyerId] : [orderId]
  const [rows] = await conn.query(
    `SELECT id, order_no AS orderNo, buyer_id AS buyerId, currency,
            item_subtotal_paise AS itemSubtotalPaise, shipping_total_paise AS shippingTotalPaise,
            grand_total_paise AS grandTotalPaise, payment_state AS paymentState,
            created_at AS createdAt
     FROM orders
     ${where}
     LIMIT 1
     FOR UPDATE`,
    params,
  )
  return rows[0] || null
}

export async function findPaymentByOrderId(executor, orderId, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? ' FOR UPDATE' : ''
  const [rows] = await executor.query(
    `SELECT id, order_id AS orderId, provider, provider_order_id AS providerOrderId,
            provider_payment_id AS providerPaymentId, amount_paise AS amountPaise,
            currency, status, captured_at AS capturedAt, created_at AS createdAt
     FROM payments
     WHERE order_id = ?
     ORDER BY id DESC
     LIMIT 1${lockSql}`,
    [orderId],
  )
  return rows[0] || null
}

export async function findPaymentByProviderOrderId(executor, providerOrderId, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? ' FOR UPDATE' : ''
  const [rows] = await executor.query(
    `SELECT id, order_id AS orderId, provider, provider_order_id AS providerOrderId,
            provider_payment_id AS providerPaymentId, amount_paise AS amountPaise,
            currency, status, captured_at AS capturedAt, created_at AS createdAt
     FROM payments
     WHERE provider_order_id = ?
     LIMIT 1${lockSql}`,
    [providerOrderId],
  )
  return rows[0] || null
}

export async function findPaymentByProviderPaymentId(executor, providerPaymentId) {
  const [rows] = await executor.query(
    `SELECT id, order_id AS orderId, status
     FROM payments
     WHERE provider_payment_id = ?
     LIMIT 1`,
    [providerPaymentId],
  )
  return rows[0] || null
}

export async function insertPaymentInitiation(conn, { orderId, amountPaise, currency = 'INR', status = 'pending' }) {
  const [res] = await conn.execute(
    `INSERT INTO payments (order_id, provider, amount_paise, currency, status)
     VALUES (?, 'razorpay', ?, ?, ?)`,
    [orderId, amountPaise, currency, status],
  )
  return res.insertId
}

export async function updatePaymentProviderOrder(executor, { paymentId, providerOrderId, status }) {
  await executor.execute(
    `UPDATE payments
     SET provider_order_id = ?, status = ?
     WHERE id = ?`,
    [providerOrderId, status, paymentId],
  )
}

export async function updatePaymentOutcome(executor, { paymentId, status, providerPaymentId = null, capturedAt = null }) {
  await executor.execute(
    `UPDATE payments
     SET status = ?,
         provider_payment_id = COALESCE(?, provider_payment_id),
         captured_at = COALESCE(?, captured_at)
     WHERE id = ?`,
    [status, providerPaymentId, capturedAt, paymentId],
  )
}

export async function insertPaymentEventIfNew(executor, { paymentId = null, providerEventId, eventType, redactedPayload }) {
  try {
    const [res] = await executor.execute(
      `INSERT INTO payment_events (payment_id, provider_event_id, event_type, processing_status, redacted_payload)
       VALUES (?, ?, ?, 'received', ?)`,
      [paymentId, providerEventId, eventType, JSON.stringify(redactedPayload)],
    )
    return { isNew: true, eventRowId: res.insertId, reprocessed: false }
  } catch (err) {
    if (err?.code === 'ER_DUP_ENTRY') {
      const [upd] = await executor.execute(
        `UPDATE payment_events
         SET processing_status = 'received',
             payment_id = COALESCE(?, payment_id)
         WHERE provider_event_id = ? AND processing_status = 'failed'`,
        [paymentId, providerEventId],
      )
      if (upd.affectedRows === 1) {
        const [[existing]] = await executor.query(
          `SELECT id FROM payment_events WHERE provider_event_id = ? LIMIT 1`,
          [providerEventId],
        )
        return { isNew: true, eventRowId: existing?.id ?? null, reprocessed: true }
      }
      return { isNew: false, eventRowId: null, reprocessed: false }
    }
    throw err
  }
}

export async function markPaymentEventStatus(executor, { eventRowId, paymentId = null, processingStatus }) {
  if (!eventRowId) return
  await executor.execute(
    `UPDATE payment_events
     SET processing_status = ?,
         payment_id = COALESCE(?, payment_id),
         processed_at = NOW(3)
     WHERE id = ?`,
    [processingStatus, paymentId, eventRowId],
  )
}

export async function upsertOpenPaymentException(
  executor,
  { paymentId = null, orderId = null, providerOrderId = null, providerPaymentId = null, type, details = {} },
) {
  const [res] = await executor.execute(
    `INSERT INTO payment_exceptions (
       payment_id, order_id, provider_order_id, provider_payment_id, type, details, status
     ) VALUES (?, ?, ?, ?, ?, ?, 'open')
     ON DUPLICATE KEY UPDATE
       details = VALUES(details),
       updated_at = NOW(3)`,
    [paymentId, orderId, providerOrderId, providerPaymentId, type, JSON.stringify(details)],
  )
  return res.insertId || null
}

export async function listPaymentExceptionsPaginated(pool, { page = 1, pageSize = 20, status = 'all', type = 'all' } = {}) {
  const offset = (page - 1) * pageSize
  const clauses = []
  const params = []
  if (status !== 'all') {
    clauses.push('pe.status = ?')
    params.push(status)
  }
  if (type !== 'all') {
    clauses.push('pe.type = ?')
    params.push(type)
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM payment_exceptions pe ${whereSql}`, params)
  const [rows] = await pool.query(
    `SELECT pe.id, pe.payment_id AS paymentId, pe.order_id AS orderId,
            pe.provider_order_id AS providerOrderId, pe.provider_payment_id AS providerPaymentId,
            pe.type, pe.details, pe.status, pe.resolved_by AS resolvedBy,
            pe.resolved_at AS resolvedAt, pe.resolution_note AS resolutionNote,
            pe.created_at AS createdAt, pe.updated_at AS updatedAt,
            o.order_no AS orderNo, o.payment_state AS orderPaymentState,
            p.status AS paymentStatus
     FROM payment_exceptions pe
     LEFT JOIN orders o ON o.id = pe.order_id
     LEFT JOIN payments p ON p.id = pe.payment_id
     ${whereSql}
     ORDER BY FIELD(pe.status, 'open', 'resolved'), pe.created_at DESC, pe.id DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  )
  return {
    items: rows.map((r) => ({
      ...r,
      details: typeof r.details === 'string' ? JSON.parse(r.details) : r.details,
    })),
    pagination: { page, pageSize, total: Number(total || 0), totalPages: Math.max(1, Math.ceil(Number(total || 0) / pageSize)) },
  }
}

export async function findPaymentExceptionById(executor, id, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? ' FOR UPDATE' : ''
  const [rows] = await executor.query(
    `SELECT pe.id, pe.payment_id AS paymentId, pe.order_id AS orderId,
            pe.provider_order_id AS providerOrderId, pe.provider_payment_id AS providerPaymentId,
            pe.type, pe.details, pe.status, pe.resolved_by AS resolvedBy,
            pe.resolved_at AS resolvedAt, pe.resolution_note AS resolutionNote,
            pe.created_at AS createdAt, pe.updated_at AS updatedAt,
            o.order_no AS orderNo, o.payment_state AS orderPaymentState,
            p.status AS paymentStatus
     FROM payment_exceptions pe
     LEFT JOIN orders o ON o.id = pe.order_id
     LEFT JOIN payments p ON p.id = pe.payment_id
     WHERE pe.id = ?
     LIMIT 1${lockSql}`,
    [id],
  )
  const row = rows[0] || null
  if (!row) return null
  return {
    ...row,
    details: typeof row.details === 'string' ? JSON.parse(row.details) : row.details,
  }
}

export async function resolvePaymentExceptionRow(conn, { exceptionId, adminUserId, resolutionNote }) {
  const [res] = await conn.execute(
    `UPDATE payment_exceptions
     SET status = 'resolved',
         resolved_by = ?,
         resolved_at = NOW(3),
         resolution_note = ?
     WHERE id = ? AND status = 'open'`,
    [adminUserId, resolutionNote, exceptionId],
  )
  return res.affectedRows === 1
}
