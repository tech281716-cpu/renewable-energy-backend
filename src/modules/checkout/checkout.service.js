import crypto from 'node:crypto'
import { recordAuditLog } from '../audit/audit.repository.js'
import { findBuyerAddressById, findBuyerOrderDetail } from '../buyer/buyer.repository.js'
import { createNotification } from '../notifications/notifications.repository.js'
import { evaluateProductPurchaseEligibility } from '../products/product-eligibility.js'
import { computeCommissionPaise, computeLineTotalPaise, computePreviewToken } from './checkout.money.js'
import {
  findActiveUnpaidOrderForBuyer,
  findBuyerCartItemsForCheckout,
  findBuyerUserForCheckout,
  findOrderByIdempotencyKey,
  getDefaultCommissionBps,
  insertOrderItemSnapshot,
  insertParentOrder,
  insertSellerOrder,
  loadProductsForCheckout,
  reserveProductStockAtomically,
} from './checkout.repository.js'
import { reclaimExpiredReservationsForProducts } from './inventory-reservations.service.js'

function createError(status, code, publicMessage, details) {
  const err = new Error(publicMessage)
  err.status = status
  err.code = code
  err.publicMessage = publicMessage
  if (details) err.details = details
  return err
}

function generateOrderNumber() {
  const d = new Date()
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase()
  return `AW-${ymd}-${rand}`
}

async function withDeadlockRetry(pool, work, maxRetries = 2) {
  let attempt = 0
  while (true) {
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      const result = await work(conn)
      await conn.commit()
      return result
    } catch (err) {
      await conn.rollback().catch(() => {})
      if (err?.code === 'ER_LOCK_DEADLOCK' && attempt < maxRetries) {
        attempt += 1
        continue
      }
      throw err
    } finally {
      conn.release()
    }
  }
}

function evaluateCheckoutLine(cartItem, productRow) {
  if (!productRow) {
    return {
      isEligible: false,
      reason: 'This product is no longer available.',
      eligibility: { availableQty: 0, isVisible: false, isPurchasable: false },
    }
  }
  const eligibility = evaluateProductPurchaseEligibility({
    status: productRow.status,
    publishedAt: productRow.publishedAt,
    sellerKycStatus: productRow.sellerKycStatus,
    sellerUserStatus: productRow.sellerUserStatus,
    categoryActive: Boolean(productRow.categoryActive),
    brandId: productRow.brandId,
    brandActive: productRow.brandId === null ? true : Boolean(productRow.brandActive),
    sellerCategoryApproved: Boolean(productRow.sellerCategoryApproved),
    stockOnHand: Number(productRow.stockOnHand),
    reservedQty: Number(productRow.reservedQty),
    pricePaise: Number(productRow.pricePaise),
  })

  if (!eligibility.isVisible) {
    return { isEligible: false, reason: 'Product is no longer eligible or published for sale.', eligibility }
  }
  if (eligibility.availableQty <= 0) {
    return { isEligible: false, reason: 'Product is currently out of stock.', eligibility }
  }
  if (Number(cartItem.quantity) > eligibility.availableQty) {
    return {
      isEligible: false,
      reason: `Only ${eligibility.availableQty} unit(s) available; reduce quantity in cart.`,
      eligibility,
    }
  }
  if (!eligibility.isPurchasable) {
    return { isEligible: false, reason: 'Product is currently unavailable for purchase.', eligibility }
  }
  return { isEligible: true, reason: null, eligibility }
}

function buildSellerGroupsAndTotals(cartItems, productsMap, defaultCommissionBps) {
  const sellerGroupsMap = new Map()
  const unavailableItems = []
  const validItems = []
  let itemSubtotalPaise = 0

  for (const ci of cartItems) {
    const product = productsMap.get(Number(ci.productId))
    const check = evaluateCheckoutLine(ci, product)
    if (!check.isEligible) {
      unavailableItems.push({
        cartItemId: ci.id,
        productId: ci.productId,
        title: product?.title || `Product #${ci.productId}`,
        quantity: Number(ci.quantity),
        availableQty: check.eligibility.availableQty,
        reason: check.reason,
      })
      continue
    }

    const unitPricePaise = Number(product.pricePaise)
    const quantity = Number(ci.quantity)
    const lineTotalPaise = computeLineTotalPaise(unitPricePaise, quantity)
    itemSubtotalPaise += lineTotalPaise

    validItems.push({
      cartItemId: ci.id,
      productId: Number(product.id),
      sellerId: Number(product.sellerId),
      title: product.title,
      sku: product.sku,
      slug: product.slug,
      unitPricePaise,
      quantity,
      lineTotalPaise,
      availableQty: check.eligibility.availableQty,
    })

    const sellerId = Number(product.sellerId)
    if (!sellerGroupsMap.has(sellerId)) {
      const commissionBps =
        product.commissionOverrideBps !== null && product.commissionOverrideBps !== undefined
          ? Number(product.commissionOverrideBps)
          : defaultCommissionBps
      sellerGroupsMap.set(sellerId, {
        sellerId,
        storeName: product.storeName,
        sellerStateCode: product.sellerStateCode,
        commissionBps,
        itemSubtotalPaise: 0,
        shippingTotalPaise: 0,
        items: [],
      })
    }
    const grp = sellerGroupsMap.get(sellerId)
    grp.itemSubtotalPaise += lineTotalPaise
    grp.items.push({
      cartItemId: ci.id,
      productId: Number(product.id),
      title: product.title,
      sku: product.sku,
      slug: product.slug,
      unitPricePaise,
      quantity,
      lineTotalPaise,
      availableQty: check.eligibility.availableQty,
    })
  }

  const sellerGroups = [...sellerGroupsMap.values()]
    .sort((a, b) => a.sellerId - b.sellerId)
    .map((grp) => {
      const { commissionPaise, sellerEarningPaise } = computeCommissionPaise(grp.itemSubtotalPaise, grp.commissionBps)
      return {
        ...grp,
        commissionPaise,
        sellerEarningPaise,
      }
    })

  return {
    sellerGroups,
    unavailableItems,
    validItems,
    itemSubtotalPaise,
    shippingTotalPaise: 0,
    grandTotalPaise: itemSubtotalPaise,
  }
}

export function createCheckoutService(pool) {
  return {
    async previewCheckout(buyerId, { addressId }) {
      const user = await findBuyerUserForCheckout(pool, buyerId)
      if (!user || user.role !== 'buyer' || user.status !== 'active') {
        throw createError(403, 'account_ineligible', 'Active buyer account is required for checkout.')
      }

      const address = await findBuyerAddressById(pool, addressId, buyerId)
      if (!address) {
        throw createError(404, 'address_not_found', 'Delivery address not found.')
      }

      const { items: cartItems } = await findBuyerCartItemsForCheckout(pool, buyerId)
      if (cartItems.length === 0) {
        throw createError(422, 'empty_cart', 'Your shopping cart is empty.')
      }

      const sortedProductIds = [...new Set(cartItems.map((i) => Number(i.productId)))].sort((a, b) => a - b)
      const products = await loadProductsForCheckout(pool, sortedProductIds)
      const productsMap = new Map(products.map((p) => [Number(p.id), p]))
      const defaultCommissionBps = await getDefaultCommissionBps(pool)

      const built = buildSellerGroupsAndTotals(cartItems, productsMap, defaultCommissionBps)
      const valid = built.unavailableItems.length === 0 && built.validItems.length > 0
      const previewToken = valid
        ? computePreviewToken({
            buyerId,
            addressId,
            items: built.validItems,
            grandTotalPaise: built.grandTotalPaise,
          })
        : null

      return {
        valid,
        address,
        sellerGroups: built.sellerGroups,
        unavailableItems: built.unavailableItems,
        summary: {
          currency: 'INR',
          taxInclusive: true,
          shippingPolicy: 'free_demo',
          itemSubtotalPaise: built.itemSubtotalPaise,
          shippingTotalPaise: built.shippingTotalPaise,
          grandTotalPaise: built.grandTotalPaise,
          sellerOrderCount: built.sellerGroups.length,
          note: 'Tax-inclusive demo pricing with free shipping. Payment gateway integration opens in Phase 11B.',
        },
        previewToken,
        errors: built.unavailableItems.map((u) => `${u.title}: ${u.reason}`),
      }
    },

    async confirmCheckout(buyerId, { addressId, idempotencyKey, previewToken }, requestMeta = {}) {
      const outcome = await withDeadlockRetry(pool, async (conn) => {
        const user = await findBuyerUserForCheckout(conn, buyerId, { forUpdate: true })
        if (!user || user.role !== 'buyer' || user.status !== 'active') {
          throw createError(403, 'account_ineligible', 'Active buyer account is required for checkout.')
        }

        const existingByKey = await findOrderByIdempotencyKey(conn, buyerId, idempotencyKey, { forUpdate: true })
        if (existingByKey) {
          const snap =
            typeof existingByKey.addressSnapshot === 'string'
              ? JSON.parse(existingByKey.addressSnapshot)
              : existingByKey.addressSnapshot || {}
          if (
            Number(snap.sourceAddressId) !== Number(addressId) ||
            (snap.previewToken && snap.previewToken !== previewToken)
          ) {
            throw createError(
              409,
              'idempotency_conflict',
              'This idempotency key was already used for a different checkout payload.',
            )
          }
          return { orderId: existingByKey.id, idempotentReplay: true }
        }

        const activeUnpaid = await findActiveUnpaidOrderForBuyer(conn, buyerId)
        if (activeUnpaid) {
          throw createError(
            409,
            'active_unpaid_order_exists',
            `You already have an awaiting-payment order (${activeUnpaid.orderNo}). Inspect or cancel it before creating a new order.`,
            { orderId: activeUnpaid.id, orderNo: activeUnpaid.orderNo },
          )
        }

        const { items: cartItems } = await findBuyerCartItemsForCheckout(conn, buyerId, { forUpdate: true })
        if (cartItems.length === 0) {
          throw createError(422, 'empty_cart', 'Your shopping cart is empty.')
        }

        const address = await findBuyerAddressById(conn, addressId, buyerId)
        if (!address) {
          throw createError(404, 'address_not_found', 'Delivery address not found.')
        }

        const sortedProductIds = [...new Set(cartItems.map((i) => Number(i.productId)))].sort((a, b) => a - b)
        // Lock product rows in ascending product_id order before lazy expiry & reservation
        await loadProductsForCheckout(conn, sortedProductIds, { forUpdate: true })
        await reclaimExpiredReservationsForProducts(conn, sortedProductIds)
        const freshProducts = await loadProductsForCheckout(conn, sortedProductIds, { forUpdate: true })
        const productsMap = new Map(freshProducts.map((p) => [Number(p.id), p]))
        const defaultCommissionBps = await getDefaultCommissionBps(conn)

        const built = buildSellerGroupsAndTotals(cartItems, productsMap, defaultCommissionBps)
        if (built.unavailableItems.length > 0 || built.validItems.length === 0) {
          throw createError(
            422,
            'checkout_ineligible',
            'Some items in your cart are unavailable or exceed available stock. Remove or update them before confirming.',
            { unavailableItems: built.unavailableItems },
          )
        }

        const currentPreviewToken = computePreviewToken({
          buyerId,
          addressId,
          items: built.validItems,
          grandTotalPaise: built.grandTotalPaise,
        })
        if (currentPreviewToken !== previewToken) {
          throw createError(
            409,
            'preview_stale',
            'Product prices or cart quantities changed since your checkout summary. Please review the updated summary and confirm again.',
          )
        }

        const orderNo = generateOrderNumber()
        const addressSnapshot = {
          sourceAddressId: address.id,
          label: address.label || null,
          recipientName: address.recipientName,
          phone: address.phone,
          line1: address.line1,
          line2: address.line2 || null,
          city: address.city,
          stateCode: address.stateCode,
          pincode: address.pincode,
          previewToken: currentPreviewToken,
        }

        const orderId = await insertParentOrder(conn, {
          orderNo,
          buyerId,
          idempotencyKey,
          addressSnapshot,
          itemSubtotalPaise: built.itemSubtotalPaise,
          shippingTotalPaise: built.shippingTotalPaise,
          grandTotalPaise: built.grandTotalPaise,
        })

        for (const grp of built.sellerGroups) {
          const suborderNo = `${orderNo}-S${grp.sellerId}`
          const sellerOrderId = await insertSellerOrder(conn, {
            orderId,
            sellerId: grp.sellerId,
            suborderNo,
            itemSubtotalPaise: grp.itemSubtotalPaise,
            shippingTotalPaise: grp.shippingTotalPaise,
            commissionBps: grp.commissionBps,
            commissionPaise: grp.commissionPaise,
            sellerEarningPaise: grp.sellerEarningPaise,
          })

          for (const item of grp.items) {
            await insertOrderItemSnapshot(conn, {
              sellerOrderId,
              productId: item.productId,
              titleSnapshot: item.title,
              skuSnapshot: item.sku,
              unitPricePaise: item.unitPricePaise,
              quantity: item.quantity,
              lineTotalPaise: item.lineTotalPaise,
            })
          }
        }

        // Reserve stock in sorted product_id order
        for (const item of [...built.validItems].sort((a, b) => a.productId - b.productId)) {
          const reserved = await reserveProductStockAtomically(conn, {
            orderId,
            productId: item.productId,
            quantity: item.quantity,
            reservationMinutes: 15,
          })
          if (!reserved) {
            throw createError(409, 'insufficient_stock', `Insufficient stock available for ${item.title}.`)
          }
        }

        await createNotification(conn, {
          userId: buyerId,
          type: 'order_awaiting_payment',
          title: `Order ${orderNo} created (awaiting payment)`,
          body: `Your order ${orderNo} across ${built.sellerGroups.length} seller(s) is awaiting payment.`,
          entityType: 'order',
          entityId: orderId,
        })

        await recordAuditLog(conn, {
          actorId: buyerId,
          action: 'buyer.checkout_created',
          entityType: 'order',
          entityId: String(orderId),
          metadata: {
            orderNo,
            sellerOrderCount: built.sellerGroups.length,
            grandTotalPaise: built.grandTotalPaise,
          },
          ipAddress: requestMeta.ipAddress,
          userAgent: requestMeta.userAgent,
        })

        return { orderId, idempotentReplay: false }
      })

      const order = await findBuyerOrderDetail(pool, outcome.orderId, buyerId)
      return { order, idempotentReplay: outcome.idempotentReplay }
    },
  }
}
