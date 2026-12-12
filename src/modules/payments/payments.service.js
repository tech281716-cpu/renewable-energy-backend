import crypto from 'node:crypto'
import { recordAuditLog } from '../audit/audit.repository.js'
import { findBuyerOrderDetail } from '../buyer/buyer.repository.js'
import { findBuyerUserForCheckout, loadProductsForCheckout } from '../checkout/checkout.repository.js'
import { createNotification } from '../notifications/notifications.repository.js'
import { evaluateProductPurchaseEligibility } from '../products/product-eligibility.js'
import { getPaymentConfig } from './payments.config.js'
import { finalizeCapturedPayment } from './payment-finalization.service.js'
import {
  findOrderForPaymentForUpdate,
  findPaymentByOrderId,
  findPaymentByProviderOrderId,
  findPaymentExceptionById,
  insertPaymentEventIfNew,
  insertPaymentInitiation,
  listPaymentExceptionsPaginated,
  markPaymentEventStatus,
  resolvePaymentExceptionRow,
  updatePaymentOutcome,
  updatePaymentProviderOrder,
  upsertOpenPaymentException,
} from './payments.repository.js'
import { withSingleRunLease } from '../../utils/job-lease.js'
import { createRazorpayAdapter } from './razorpay.adapter.js'

const CAPTURED_FUND_EXCEPTION_TYPES = new Set([
  'paid_after_cancel',
  'amount_mismatch',
  'currency_mismatch',
  'duplicate_payment',
  'finalization_failed',
])

function createError(status, code, publicMessage, details) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  if (details) err.details = details
  return err
}

function getReceiptForAttempt(orderNo, paymentId) {
  return `${orderNo}-P${paymentId}`
}

async function notifyActiveAdmins(executor, { type, title, body, entityType, entityId }) {
  const [admins] = await executor.query(`SELECT id FROM users WHERE role = 'admin' AND status = 'active'`)
  for (const admin of admins) {
    await createNotification(executor, {
      userId: admin.id,
      type,
      title,
      body,
      entityType,
      entityId,
    })
  }
}

export function createPaymentsService(pool, { env = process.env, adapterFactory = createRazorpayAdapter } = {}) {
  const escalateMinutes = Math.max(1, Number(env.PAYMENT_UNCERTAIN_ESCALATE_MINUTES || 15))

  function resolveConfigAndAdapter() {
    const config = getPaymentConfig(env)
    const adapter = adapterFactory({
      keyId: config.keyId,
      keySecret: config.keySecret,
      webhookSecret: config.webhookSecret,
    })
    return { config, adapter }
  }

  async function resolveUncertainInitiationByReceipt(adapter, { order, payment, actorId }) {
    const expectedReceipt = getReceiptForAttempt(order.orderNo, payment.id)
    const list = await adapter.fetchOrdersByReceipt(expectedReceipt)
    const items = Array.isArray(list?.items) ? list.items : []
    const receiptMatches = items.filter((o) => String(o?.receipt || '') === expectedReceipt)

    if (receiptMatches.length > 1) {
      await upsertOpenPaymentException(pool, {
        paymentId: payment.id,
        orderId: order.id,
        type: 'uncertain_initiation',
        details: {
          reason: 'multiple_provider_orders_for_receipt',
          receipt: expectedReceipt,
          matchCount: receiptMatches.length,
        },
      })
      await notifyActiveAdmins(pool, {
        type: 'payment_exception_review',
        title: `Uncertain payment initiation: ${order.orderNo}`,
        body: `Multiple Razorpay orders matched receipt ${expectedReceipt}.`,
        entityType: 'order',
        entityId: order.id,
      })
      await recordAuditLog(pool, {
        actorId,
        action: 'payment.uncertain_initiation_multiple',
        entityType: 'order',
        entityId: String(order.id),
        metadata: { paymentId: payment.id, receipt: expectedReceipt, matchCount: receiptMatches.length },
      })
      return { status: 'multiple_matches', expectedReceipt }
    }

    if (receiptMatches.length === 1) {
      const matched = receiptMatches[0]
      if (String(matched.currency || '').toUpperCase() !== 'INR') {
        await upsertOpenPaymentException(pool, {
          paymentId: payment.id,
          orderId: order.id,
          providerOrderId: matched.id || null,
          type: 'currency_mismatch',
          details: { reason: 'receipt_lookup_currency_mismatch', expectedCurrency: 'INR', receivedCurrency: matched.currency || null },
        })
        return { status: 'mismatch', reason: 'currency_mismatch' }
      }
      if (Number(matched.amount) !== Number(order.grandTotalPaise)) {
        await upsertOpenPaymentException(pool, {
          paymentId: payment.id,
          orderId: order.id,
          providerOrderId: matched.id || null,
          type: 'amount_mismatch',
          details: { reason: 'receipt_lookup_amount_mismatch', expectedAmountPaise: Number(order.grandTotalPaise), receivedAmountPaise: Number(matched.amount || 0) },
        })
        return { status: 'mismatch', reason: 'amount_mismatch' }
      }

      await updatePaymentProviderOrder(pool, {
        paymentId: payment.id,
        providerOrderId: matched.id,
        status: 'created',
      })
      await pool.execute(`UPDATE orders SET payment_state = 'pending' WHERE id = ? AND payment_state = 'created'`, [order.id])
      await recordAuditLog(pool, {
        actorId,
        action: 'payment.uncertain_initiation_recovered',
        entityType: 'order',
        entityId: String(order.id),
        metadata: { paymentId: payment.id, providerOrderId: matched.id, receipt: expectedReceipt },
      })
      return { status: 'recovered', providerOrderId: matched.id }
    }

    // Zero matches: NEVER create another payable provider order blindly
    const ageMs = Date.now() - new Date(payment.createdAt || Date.now()).getTime()
    const escalated = ageMs >= escalateMinutes * 60_000
    await upsertOpenPaymentException(pool, {
      paymentId: payment.id,
      orderId: order.id,
      type: 'uncertain_initiation',
      details: {
        reason: 'empty_receipt_lookup',
        receipt: expectedReceipt,
        escalated,
      },
    })
    if (escalated) {
      await notifyActiveAdmins(pool, {
        type: 'payment_exception_review',
        title: `Escalated uncertain initiation: ${order.orderNo}`,
        body: `Payment #${payment.id} exceeded ${escalateMinutes}m with empty Razorpay receipt lookup.`,
        entityType: 'order',
        entityId: order.id,
      })
    }
    return { status: 'not_found', escalated, expectedReceipt }
  }

  return {
    getPublicConfig() {
      const config = getPaymentConfig(env)
      return {
        provider: config.provider,
        mode: config.mode,
        configured: config.isConfigured,
        keyId: config.isConfigured ? config.keyId : null,
      }
    },

    async initiateOrderPayment(buyerId, orderId, requestMeta = {}) {
      const { config, adapter } = resolveConfigAndAdapter()
      if (!config.isConfigured) {
        throw createError(503, 'payment_gateway_unconfigured', 'Razorpay test payment credentials are not configured on the server.')
      }

      const prep = await (async () => {
        const conn = await pool.getConnection()
        try {
          await conn.beginTransaction()

          const buyer = await findBuyerUserForCheckout(conn, buyerId, { forUpdate: true })
          if (!buyer || buyer.role !== 'buyer' || buyer.status !== 'active') {
            throw createError(403, 'account_ineligible', 'Active buyer account is required.')
          }

          const order = await findOrderForPaymentForUpdate(conn, orderId, buyerId)
          if (!order) {
            throw createError(404, 'order_not_found', 'Order not found.')
          }
          if (order.paymentState === 'paid') {
            throw createError(409, 'order_already_paid', 'This order has already been paid.')
          }
          if (order.paymentState === 'expired' || order.paymentState === 'needs_review') {
            throw createError(409, 'order_not_payable', `Order in status '${order.paymentState}' cannot be paid.`)
          }
          if (String(order.currency).toUpperCase() !== 'INR' || Number(order.grandTotalPaise) <= 0) {
            throw createError(422, 'invalid_order_amount', 'Order currency/amount is invalid.')
          }

          const [activeHolds] = await conn.query(
            `SELECT product_id AS productId, quantity, expires_at AS expiresAt
             FROM inventory_reservations
             WHERE order_id = ? AND status = 'active' AND expires_at > NOW(3)
             ORDER BY product_id ASC`,
            [order.id],
          )
          if (activeHolds.length === 0) {
            throw createError(409, 'reservation_expired', 'Order inventory reservation has expired. Place a new checkout order.')
          }

          const productIds = activeHolds.map((h) => Number(h.productId))
          const products = await loadProductsForCheckout(conn, productIds)
          if (products.length !== productIds.length) {
            throw createError(422, 'order_products_unavailable', 'One or more products in this order are no longer eligible.')
          }
          for (const p of products) {
            const elig = evaluateProductPurchaseEligibility({
              status: p.status,
              publishedAt: p.publishedAt,
              sellerKycStatus: p.sellerKycStatus,
              sellerUserStatus: p.sellerUserStatus,
              categoryActive: Boolean(p.categoryActive),
              brandId: p.brandId,
              brandActive: p.brandId === null ? true : Boolean(p.brandActive),
              sellerCategoryApproved: Boolean(p.sellerCategoryApproved),
              stockOnHand: Number(p.stockOnHand),
              reservedQty: Number(p.reservedQty),
              pricePaise: Number(p.pricePaise),
            })
            if (!elig.isVisible) {
              throw createError(422, 'seller_or_category_ineligible', `${p.title} is no longer eligible for payment initiation.`)
            }
          }

          const existingPayment = await findPaymentByOrderId(conn, order.id, { forUpdate: true })
          if (existingPayment) {
            if (existingPayment.status === 'paid') {
              throw createError(409, 'order_already_paid', 'Payment has already been captured for this order.')
            }
            if (existingPayment.status === 'created' && existingPayment.providerOrderId) {
              await conn.commit()
              return {
                mode: 'reuse',
                order,
                paymentId: existingPayment.id,
                providerOrderId: existingPayment.providerOrderId,
              }
            }
            if (existingPayment.status === 'pending' && !existingPayment.providerOrderId) {
              await conn.commit()
              return {
                mode: 'lookup_uncertain',
                order,
                payment: existingPayment,
              }
            }
          }

          const paymentId = await insertPaymentInitiation(conn, {
            orderId: order.id,
            amountPaise: order.grandTotalPaise,
            currency: 'INR',
            status: 'pending',
          })

          await recordAuditLog(conn, {
            actorId: buyerId,
            action: 'payment.initiation_started',
            entityType: 'order',
            entityId: String(order.id),
            metadata: { orderNo: order.orderNo, paymentId, amountPaise: Number(order.grandTotalPaise) },
            ipAddress: requestMeta.ipAddress,
            userAgent: requestMeta.userAgent,
          })

          await conn.commit()
          return { mode: 'create', order, paymentId }
        } catch (err) {
          await conn.rollback().catch(() => {})
          throw err
        } finally {
          conn.release()
        }
      })()

      if (prep.mode === 'reuse') {
        return {
          keyId: config.keyId,
          provider: 'razorpay',
          mode: 'test',
          orderId: prep.order.id,
          orderNo: prep.order.orderNo,
          paymentId: prep.paymentId,
          providerOrderId: prep.providerOrderId,
          amountPaise: Number(prep.order.grandTotalPaise),
          currency: 'INR',
          reused: true,
        }
      }

      if (prep.mode === 'lookup_uncertain') {
        const lookup = await resolveUncertainInitiationByReceipt(adapter, {
          order: prep.order,
          payment: prep.payment,
          actorId: buyerId,
        })
        if (lookup.status === 'recovered') {
          return {
            keyId: config.keyId,
            provider: 'razorpay',
            mode: 'test',
            orderId: prep.order.id,
            orderNo: prep.order.orderNo,
            paymentId: prep.payment.id,
            providerOrderId: lookup.providerOrderId,
            amountPaise: Number(prep.order.grandTotalPaise),
            currency: 'INR',
            reused: true,
          }
        }
        throw createError(
          409,
          'payment_being_verified',
          'Payment is being verified with Razorpay. Please check back shortly.',
        )
      }

      // External Razorpay order creation OUTSIDE any MySQL transaction
      const receipt = getReceiptForAttempt(prep.order.orderNo, prep.paymentId)
      let rzpOrder
      try {
        rzpOrder = await adapter.createOrder({
          amountPaise: Number(prep.order.grandTotalPaise),
          currency: 'INR',
          receipt,
          notes: {
            localOrderId: String(prep.order.id),
            localOrderNo: prep.order.orderNo,
            localPaymentId: String(prep.paymentId),
          },
        })
      } catch (err) {
        if (err?.code === 'provider_rejected') {
          await updatePaymentOutcome(pool, { paymentId: prep.paymentId, status: 'failed' }).catch(() => {})
          throw err
        }
        // Ambiguous / timeout failure: keep 'pending' (do NOT mark failed), open uncertain_initiation exception
        await upsertOpenPaymentException(pool, {
          paymentId: prep.paymentId,
          orderId: prep.order.id,
          type: 'uncertain_initiation',
          details: {
            reason: err?.code || 'create_order_timeout',
            receipt,
            amountPaise: Number(prep.order.grandTotalPaise),
          },
        }).catch(() => {})
        await pool
          .execute(`UPDATE orders SET payment_state = 'pending' WHERE id = ? AND payment_state = 'created'`, [prep.order.id])
          .catch(() => {})
        await notifyActiveAdmins(pool, {
          type: 'payment_exception_review',
          title: `Uncertain payment initiation: ${prep.order.orderNo}`,
          body: `Razorpay order creation timed out or returned an ambiguous error for ${receipt}.`,
          entityType: 'order',
          entityId: prep.order.id,
        }).catch(() => {})
        await recordAuditLog(pool, {
          actorId: buyerId,
          action: 'payment.uncertain_initiation',
          entityType: 'order',
          entityId: String(prep.order.id),
          metadata: { paymentId: prep.paymentId, receipt, reason: err?.code || 'provider_unavailable' },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        }).catch(() => {})
        throw createError(
          502,
          'payment_being_verified',
          'Payment is being verified with Razorpay. Please check back shortly.',
        )
      }

      if (!rzpOrder?.id) {
        await upsertOpenPaymentException(pool, {
          paymentId: prep.paymentId,
          orderId: prep.order.id,
          type: 'uncertain_initiation',
          details: { reason: 'missing_provider_order_id', receipt },
        }).catch(() => {})
        throw createError(502, 'payment_being_verified', 'Payment is being verified with Razorpay. Please check back shortly.')
      }

      await updatePaymentProviderOrder(pool, {
        paymentId: prep.paymentId,
        providerOrderId: rzpOrder.id,
        status: 'created',
      })
      await pool.execute(`UPDATE orders SET payment_state = 'pending' WHERE id = ? AND payment_state = 'created'`, [prep.order.id])

      return {
        keyId: config.keyId,
        provider: 'razorpay',
        mode: 'test',
        orderId: prep.order.id,
        orderNo: prep.order.orderNo,
        paymentId: prep.paymentId,
        providerOrderId: rzpOrder.id,
        amountPaise: Number(prep.order.grandTotalPaise),
        currency: 'INR',
        reused: false,
      }
    },

    async verifyBrowserPayment(buyerId, { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature }, requestMeta = {}) {
      const { config, adapter } = resolveConfigAndAdapter()
      if (!config.isConfigured) {
        throw createError(503, 'payment_gateway_unconfigured', 'Razorpay test payment credentials are not configured.')
      }

      const [[order]] = await pool.query(
        `SELECT id, order_no AS orderNo, buyer_id AS buyerId, grand_total_paise AS grandTotalPaise,
                currency, payment_state AS paymentState
         FROM orders
         WHERE id = ? AND buyer_id = ?
         LIMIT 1`,
        [orderId, buyerId],
      )
      if (!order) {
        throw createError(404, 'order_not_found', 'Order not found.')
      }

      const payment = await findPaymentByProviderOrderId(pool, razorpayOrderId)
      if (!payment || Number(payment.orderId) !== Number(order.id)) {
        throw createError(400, 'provider_order_mismatch', 'Razorpay order ID does not match this order.')
      }

      const validSig = adapter.verifyPaymentSignature({
        providerOrderId: payment.providerOrderId,
        providerPaymentId: razorpayPaymentId,
        signature: razorpaySignature,
      })
      if (!validSig) {
        await recordAuditLog(pool, {
          actorId: buyerId,
          action: 'payment.invalid_signature',
          entityType: 'order',
          entityId: String(order.id),
          metadata: { paymentId: payment.id, razorpayPaymentId },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        }).catch(() => {})
        throw createError(400, 'invalid_payment_signature', 'Payment signature verification failed.')
      }

      const providerPayment = await adapter.fetchPayment(razorpayPaymentId)
      if (!providerPayment || providerPayment.order_id !== payment.providerOrderId) {
        throw createError(400, 'provider_payment_mismatch', 'Provider payment does not belong to the expected order.')
      }
      if (
        Number(providerPayment.amount) !== Number(order.grandTotalPaise) ||
        String(providerPayment.currency || '').toUpperCase() !== 'INR'
      ) {
        const res = await finalizeCapturedPayment(pool, {
          orderId: order.id,
          paymentId: payment.id,
          providerOrderId: payment.providerOrderId,
          providerPaymentId: razorpayPaymentId,
          amountPaise: Number(providerPayment.amount || 0),
          currency: providerPayment.currency || 'UNKNOWN',
          actorId: buyerId,
          source: 'verify_mismatch',
        })
        const updatedOrder = await findBuyerOrderDetail(pool, order.id, buyerId)
        return { verification: res, order: updatedOrder }
      }

      if (providerPayment.status === 'captured') {
        const res = await finalizeCapturedPayment(pool, {
          orderId: order.id,
          paymentId: payment.id,
          providerOrderId: payment.providerOrderId,
          providerPaymentId: razorpayPaymentId,
          amountPaise: Number(providerPayment.amount),
          currency: providerPayment.currency,
          capturedAt: providerPayment.created_at ? new Date(providerPayment.created_at * 1000) : new Date(),
          actorId: buyerId,
          source: 'verify',
        })
        const updatedOrder = await findBuyerOrderDetail(pool, order.id, buyerId)
        return { verification: res, order: updatedOrder }
      }

      if (providerPayment.status === 'authorized') {
        await updatePaymentOutcome(pool, {
          paymentId: payment.id,
          status: 'pending',
          providerPaymentId: razorpayPaymentId,
        })
        await pool.execute(`UPDATE orders SET payment_state = 'pending' WHERE id = ? AND payment_state = 'created'`, [order.id])
        const updatedOrder = await findBuyerOrderDetail(pool, order.id, buyerId)
        return { verification: { outcome: 'pending_capture', paymentState: 'pending' }, order: updatedOrder }
      }

      await updatePaymentOutcome(pool, {
        paymentId: payment.id,
        status: 'failed',
        providerPaymentId: razorpayPaymentId,
      })
      await pool.execute(
        `UPDATE orders SET payment_state = 'failed' WHERE id = ? AND payment_state IN ('created', 'pending')`,
        [order.id],
      )
      const updatedOrder = await findBuyerOrderDetail(pool, order.id, buyerId)
      return { verification: { outcome: 'failed', paymentState: 'failed' }, order: updatedOrder }
    },

    async handleWebhook({ rawBodyBuffer, signature, eventId }) {
      const { config, adapter } = resolveConfigAndAdapter()
      if (!config.isWebhookConfigured) {
        throw createError(503, 'webhook_unconfigured', 'Razorpay webhook secret is not configured.')
      }

      const validSig = adapter.verifyWebhookSignature({ rawBodyBuffer, signature })
      if (!validSig) {
        throw createError(400, 'invalid_webhook_signature', 'Invalid Razorpay webhook signature.')
      }

      let payload
      try {
        payload = JSON.parse(rawBodyBuffer.toString('utf8'))
      } catch {
        throw createError(400, 'invalid_webhook_payload', 'Malformed webhook JSON payload.')
      }

      const eventType = String(payload?.event || '')
      const rawBodySha = crypto.createHash('sha256').update(rawBodyBuffer).digest('hex')
      const providerEventId = String(eventId || '').trim() || `no-hdr-sha256-${rawBodySha}`
      const payEntity = payload?.payload?.payment?.entity || null
      const ordEntity = payload?.payload?.order?.entity || null
      const providerOrderId = payEntity?.order_id || ordEntity?.id || null

      const payment = providerOrderId ? await findPaymentByProviderOrderId(pool, providerOrderId) : null

      const { isNew, eventRowId } = await insertPaymentEventIfNew(pool, {
        paymentId: payment?.id ?? null,
        providerEventId,
        eventType,
        redactedPayload: {
          event: eventType,
          providerOrderId,
          providerPaymentId: payEntity?.id || null,
          status: payEntity?.status || ordEntity?.status || null,
          amount: payEntity?.amount || ordEntity?.amount || null,
          currency: payEntity?.currency || ordEntity?.currency || null,
        },
      })
      if (!isNew) {
        return { accepted: true, deduplicated: true }
      }

      try {
        if (!payment) {
          await upsertOpenPaymentException(pool, {
            providerOrderId,
            providerPaymentId: payEntity?.id || null,
            type: 'unknown_webhook_payment',
            details: {
              eventType,
              providerEventId,
              providerOrderId,
              providerPaymentId: payEntity?.id || null,
              amount: payEntity?.amount ?? ordEntity?.amount_paid ?? null,
              currency: payEntity?.currency || ordEntity?.currency || null,
            },
          })
          await notifyActiveAdmins(pool, {
            type: 'payment_exception_review',
            title: `Unknown webhook payment: ${providerOrderId || 'no-order-id'}`,
            body: `Webhook ${eventType} (${providerEventId}) referenced an unknown local payment.`,
            entityType: 'payment_event',
            entityId: eventRowId || 0,
          })
          await recordAuditLog(pool, {
            actorId: null,
            action: 'payment.unknown_webhook_payment',
            entityType: 'payment_event',
            entityId: String(eventRowId || providerEventId),
            metadata: { eventType, providerEventId, providerOrderId, providerPaymentId: payEntity?.id || null },
          })
          await markPaymentEventStatus(pool, { eventRowId, processingStatus: 'ignored' })
          return { accepted: true, ignored: true, reason: 'unknown_provider_order' }
        }

        if (eventType === 'payment.captured' || (eventType === 'order.paid' && payEntity?.status === 'captured')) {
          const res = await finalizeCapturedPayment(pool, {
            orderId: payment.orderId,
            paymentId: payment.id,
            providerOrderId,
            providerPaymentId: payEntity?.id,
            amountPaise: Number(payEntity?.amount ?? ordEntity?.amount_paid ?? 0),
            currency: payEntity?.currency || ordEntity?.currency || 'INR',
            capturedAt: payEntity?.created_at ? new Date(payEntity.created_at * 1000) : new Date(),
            source: `webhook:${eventType}`,
          })
          await markPaymentEventStatus(pool, { eventRowId, paymentId: payment.id, processingStatus: 'processed' })
          return { accepted: true, outcome: res.outcome }
        }

        if (eventType === 'payment.authorized') {
          if (payment.status !== 'paid' && payment.status !== 'needs_review') {
            await updatePaymentOutcome(pool, {
              paymentId: payment.id,
              status: 'pending',
              providerPaymentId: payEntity?.id || null,
            })
            await pool.execute(
              `UPDATE orders SET payment_state = 'pending' WHERE id = ? AND payment_state = 'created'`,
              [payment.orderId],
            )
          }
          await markPaymentEventStatus(pool, { eventRowId, paymentId: payment.id, processingStatus: 'processed' })
          return { accepted: true, outcome: 'authorized_pending' }
        }

        if (eventType === 'payment.failed') {
          if (payment.status !== 'paid' && payment.status !== 'needs_review') {
            await updatePaymentOutcome(pool, {
              paymentId: payment.id,
              status: 'failed',
              providerPaymentId: payEntity?.id || null,
            })
            await pool.execute(
              `UPDATE orders SET payment_state = 'failed' WHERE id = ? AND payment_state IN ('created', 'pending')`,
              [payment.orderId],
            )
          }
          await markPaymentEventStatus(pool, { eventRowId, paymentId: payment.id, processingStatus: 'processed' })
          return { accepted: true, outcome: 'failed' }
        }

        await markPaymentEventStatus(pool, { eventRowId, paymentId: payment.id, processingStatus: 'ignored' })
        return { accepted: true, ignored: true }
      } catch (err) {
        await markPaymentEventStatus(pool, { eventRowId, paymentId: payment?.id ?? null, processingStatus: 'failed' }).catch(() => {})
        await upsertOpenPaymentException(pool, {
          paymentId: payment?.id ?? null,
          orderId: payment?.orderId ?? null,
          providerOrderId,
          providerPaymentId: payEntity?.id || null,
          type: 'webhook_processing_failed',
          details: { eventType, providerEventId, reason: err?.code || 'webhook_processing_error' },
        }).catch(() => {})
        await notifyActiveAdmins(pool, {
          type: 'payment_exception_review',
          title: `Webhook processing failed: ${eventType}`,
          body: `Event ${providerEventId} failed during processing and remains retryable.`,
          entityType: 'payment_event',
          entityId: eventRowId || 0,
        }).catch(() => {})
        await recordAuditLog(pool, {
          actorId: null,
          action: 'payment.webhook_processing_failed',
          entityType: 'payment_event',
          entityId: String(eventRowId || providerEventId),
          metadata: { eventType, providerEventId, reason: err?.code || 'webhook_processing_error' },
        }).catch(() => {})
        throw err
      }
    },

    async reconcileAdminPayment(adminUserId, paymentId, { action, note }, requestMeta = {}) {
      const [[row]] = await pool.query(
        `SELECT p.id, p.order_id AS orderId, p.provider_order_id AS providerOrderId,
                p.provider_payment_id AS providerPaymentId, p.status, p.created_at AS createdAt,
                o.order_no AS orderNo, o.grand_total_paise AS grandTotalPaise, o.payment_state AS paymentState
         FROM payments p
         INNER JOIN orders o ON o.id = p.order_id
         WHERE p.id = ?
         LIMIT 1`,
        [paymentId],
      )
      if (!row) throw createError(404, 'payment_not_found', 'Payment record not found.')

      if (action === 'mark_needs_review') {
        await updatePaymentOutcome(pool, { paymentId: row.id, status: 'needs_review' })
        await pool.execute(`UPDATE orders SET payment_state = 'needs_review' WHERE id = ? AND payment_state <> 'paid'`, [row.orderId])
        await recordAuditLog(pool, {
          actorId: adminUserId,
          action: 'admin.payment_marked_needs_review',
          entityType: 'payment',
          entityId: String(row.id),
          metadata: { note, orderNo: row.orderNo },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
        return { reconciled: true, status: 'needs_review' }
      }

      if (action === 'mark_failed') {
        if (row.status === 'paid' || row.paymentState === 'paid') {
          throw createError(409, 'already_paid', 'Paid payments cannot be marked failed.')
        }
        await updatePaymentOutcome(pool, { paymentId: row.id, status: 'failed' })
        await pool.execute(`UPDATE orders SET payment_state = 'failed' WHERE id = ? AND payment_state IN ('created', 'pending', 'needs_review')`, [row.orderId])
        await recordAuditLog(pool, {
          actorId: adminUserId,
          action: 'admin.payment_marked_failed',
          entityType: 'payment',
          entityId: String(row.id),
          metadata: { note, orderNo: row.orderNo },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })
        return { reconciled: true, status: 'failed' }
      }

      // action === 'reconcile'
      const { config, adapter } = resolveConfigAndAdapter()
      if (!config.isConfigured) {
        throw createError(409, 'cannot_reconcile', 'Razorpay test credentials are not configured.')
      }

      let providerOrderId = row.providerOrderId
      if (!providerOrderId) {
        const lookup = await resolveUncertainInitiationByReceipt(adapter, {
          order: { id: row.orderId, orderNo: row.orderNo, grandTotalPaise: row.grandTotalPaise },
          payment: row,
          actorId: adminUserId,
        })
        if (lookup.status !== 'recovered') {
          return { reconciled: true, outcome: `uncertain_initiation_${lookup.status}` }
        }
        providerOrderId = lookup.providerOrderId
      }

      const list = await adapter.fetchOrderPayments(providerOrderId)
      const items = Array.isArray(list?.items) ? list.items : []
      const captured = items.find((p) => p.status === 'captured')
      if (captured) {
        const res = await finalizeCapturedPayment(pool, {
          orderId: row.orderId,
          paymentId: row.id,
          providerOrderId,
          providerPaymentId: captured.id,
          amountPaise: Number(captured.amount),
          currency: captured.currency || 'INR',
          capturedAt: captured.created_at ? new Date(captured.created_at * 1000) : new Date(),
          actorId: adminUserId,
          source: 'admin_reconcile',
        })
        return { reconciled: true, outcome: res.outcome }
      }

      await recordAuditLog(pool, {
        actorId: adminUserId,
        action: 'admin.payment_reconciled_no_capture',
        entityType: 'payment',
        entityId: String(row.id),
        metadata: { note, providerOrderId, providerPaymentCount: items.length },
        ipAddress: requestMeta.ipAddress,
        userAgent: requestMeta.userAgent,
      })
      return { reconciled: true, outcome: 'no_captured_payment_found' }
    },

    listPaymentExceptions(filters) {
      return listPaymentExceptionsPaginated(pool, filters)
    },

    async getPaymentException(exceptionId) {
      const exception = await findPaymentExceptionById(pool, exceptionId)
      if (!exception) throw createError(404, 'exception_not_found', 'Payment exception not found.')
      return { exception }
    },

    async resolvePaymentException(adminUserId, exceptionId, { resolutionNote }, requestMeta = {}) {
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        const exc = await findPaymentExceptionById(conn, exceptionId, { forUpdate: true })
        if (!exc) throw createError(404, 'exception_not_found', 'Payment exception not found.')
        if (exc.status !== 'open') {
          throw createError(409, 'already_resolved', 'This payment exception is already resolved.')
        }

        // Refuse resolution while related captured funds remain unfinalized and unrefunded
        const hasUnresolvedCapturedState =
          exc.orderPaymentState === 'needs_review' ||
          exc.paymentStatus === 'needs_review' ||
          (CAPTURED_FUND_EXCEPTION_TYPES.has(exc.type) &&
            exc.orderPaymentState !== 'paid' &&
            exc.orderPaymentState !== 'refunded' &&
            exc.paymentStatus !== 'paid' &&
            exc.paymentStatus !== 'refunded' &&
            exc.paymentStatus !== 'failed')

        if (hasUnresolvedCapturedState) {
          throw createError(
            409,
            'unresolved_captured_funds',
            'Cannot resolve exception while captured funds remain unfinalized or unrefunded.',
          )
        }

        await resolvePaymentExceptionRow(conn, {
          exceptionId,
          adminUserId,
          resolutionNote,
        })

        await recordAuditLog(conn, {
          actorId: adminUserId,
          action: 'admin.payment_exception_resolved',
          entityType: 'payment_exception',
          entityId: String(exceptionId),
          metadata: { type: exc.type, orderId: exc.orderId, paymentId: exc.paymentId, resolutionNote },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })

        await conn.commit()
      } catch (err) {
        await conn.rollback().catch(() => {})
        throw err
      } finally {
        conn.release()
      }
      return this.getPaymentException(exceptionId)
    },

    async reconcilePendingPayments({ minAgeMinutes = 15, actorId = null } = {}) {
      const { config, adapter } = resolveConfigAndAdapter()
      if (!config.isConfigured) {
        throw createError(503, 'payment_gateway_unconfigured', 'Razorpay test credentials are not configured.')
      }

      const leaseResult = await withSingleRunLease(pool, 'aminoweb_job_payment_recovery', async () => {
        const [candidates] = await pool.query(
          `SELECT p.id, p.order_id AS orderId, p.provider_order_id AS providerOrderId,
                  p.status, p.created_at AS createdAt,
                  o.order_no AS orderNo, o.grand_total_paise AS grandTotalPaise, o.payment_state AS paymentState
           FROM payments p
           INNER JOIN orders o ON o.id = p.order_id
           WHERE p.status IN ('created', 'pending')
             AND o.payment_state IN ('created', 'pending')
             AND p.created_at <= DATE_SUB(NOW(3), INTERVAL ? MINUTE)
           ORDER BY p.id ASC`,
          [minAgeMinutes],
        )

        const summary = { checked: candidates.length, finalized: 0, alreadyPaid: 0, needsReview: 0, recovered: 0, pending: 0 }

        for (const row of candidates) {
          let providerOrderId = row.providerOrderId
          if (!providerOrderId) {
            const lookup = await resolveUncertainInitiationByReceipt(adapter, {
              order: { id: row.orderId, orderNo: row.orderNo, grandTotalPaise: row.grandTotalPaise },
              payment: row,
              actorId,
            })
            if (lookup.status !== 'recovered') {
              summary.pending += 1
              continue
            }
            providerOrderId = lookup.providerOrderId
            summary.recovered += 1
          }

          const list = await adapter.fetchOrderPayments(providerOrderId)
          const items = Array.isArray(list?.items) ? list.items : []
          const captured = items.find((p) => p.status === 'captured')
          if (captured) {
            const res = await finalizeCapturedPayment(pool, {
              orderId: row.orderId,
              paymentId: row.id,
              providerOrderId,
              providerPaymentId: captured.id,
              amountPaise: Number(captured.amount),
              currency: captured.currency || 'INR',
              capturedAt: captured.created_at ? new Date(captured.created_at * 1000) : new Date(),
              actorId,
              source: 'recovery_job',
            })
            if (res.outcome === 'paid') summary.finalized += 1
            else if (res.outcome === 'already_paid') summary.alreadyPaid += 1
            else if (res.outcome === 'needs_review') summary.needsReview += 1
            continue
          }

          // Never release reservations solely because local payment failed or timer expired
          summary.pending += 1
        }

        return summary
      })

      if (leaseResult.skippedDueToLease) {
        return { skippedDueToLease: true, checked: 0, finalized: 0, alreadyPaid: 0, needsReview: 0, recovered: 0, pending: 0 }
      }
      const { skippedDueToLease: _skipped, ...summary } = leaseResult
      return summary
    },
  }
}
