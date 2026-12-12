import { PUBLIC_PRODUCT_JOINS, evaluateProductPurchaseEligibility } from '../products/product-eligibility.js'

export async function ensureCartForBuyer(conn, buyerId) {
  const [res] = await conn.execute(
    `INSERT INTO carts (buyer_id) VALUES (?)
     ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
    [buyerId],
  )
  return res.insertId
}

export async function lockProductForCartValidation(conn, productId) {
  const [rows] = await conn.query(
    `SELECT p.id, p.seller_id AS sellerId, p.category_id AS categoryId, p.brand_id AS brandId,
            p.slug, p.title, p.price_paise AS pricePaise, p.stock_on_hand AS stockOnHand, p.reserved_qty AS reservedQty,
            p.status, p.published_at AS publishedAt,
            c.active AS categoryActive, b.active AS brandActive,
            sp.store_name AS storeName, sp.kyc_status AS sellerKycStatus, u.status AS sellerUserStatus,
            EXISTS (
              SELECT 1 FROM seller_categories sc
              WHERE sc.seller_id = p.seller_id AND sc.category_id = p.category_id AND sc.status = 'approved'
            ) AS sellerCategoryApproved
     FROM products p
     ${PUBLIC_PRODUCT_JOINS}
     WHERE p.id = ?
     LIMIT 1 FOR UPDATE`,
    [productId],
  )
  const r = rows[0] || null
  if (!r) return null
  return {
    ...r,
    pricePaise: Number(r.pricePaise),
    stockOnHand: Number(r.stockOnHand),
    reservedQty: Number(r.reservedQty),
    categoryActive: Boolean(r.categoryActive),
    brandActive: r.brandId === null ? true : Boolean(r.brandActive),
    sellerCategoryApproved: Boolean(r.sellerCategoryApproved),
  }
}

export async function lockCartItemForUpdate(conn, cartId, productId) {
  const [rows] = await conn.query(
    `SELECT id, quantity FROM cart_items WHERE cart_id = ? AND product_id = ? LIMIT 1 FOR UPDATE`,
    [cartId, productId],
  )
  return rows[0] || null
}

export async function countCartLines(conn, cartId) {
  const [[{ total }]] = await conn.query(`SELECT COUNT(*) AS total FROM cart_items WHERE cart_id = ?`, [cartId])
  return Number(total || 0)
}

export async function lockOwnedCartItemById(conn, buyerId, itemId) {
  const [rows] = await conn.query(
    `SELECT ci.id, ci.cart_id AS cartId, ci.product_id AS productId, ci.quantity
     FROM cart_items ci
     INNER JOIN carts c ON c.id = ci.cart_id
     WHERE ci.id = ? AND c.buyer_id = ?
     LIMIT 1 FOR UPDATE`,
    [itemId, buyerId],
  )
  return rows[0] || null
}

export async function deleteOwnedCartItem(pool, buyerId, itemId) {
  const [res] = await pool.execute(
    `DELETE ci FROM cart_items ci
     INNER JOIN carts c ON c.id = ci.cart_id
     WHERE ci.id = ? AND c.buyer_id = ?`,
    [itemId, buyerId],
  )
  return res.affectedRows > 0
}

export async function clearBuyerCartItems(pool, buyerId) {
  await pool.execute(
    `DELETE ci FROM cart_items ci
     INNER JOIN carts c ON c.id = ci.cart_id
     WHERE c.buyer_id = ?`,
    [buyerId],
  )
}

function emptyCartPayload() {
  return {
    cartId: null,
    sellerGroups: [],
    summary: {
      totalLines: 0,
      totalQuantity: 0,
      validItemCount: 0,
      unavailableItemCount: 0,
      isCartValid: false,
      subtotalPaise: 0,
      shippingPolicy: 'free_demo',
      shippingPaise: 0,
      indicativeTotalPaise: 0,
      note: 'Indicative cart total only. Stock is not reserved and final price/stock are revalidated at checkout.',
    },
  }
}

export async function loadHydratedCart(pool, buyerId) {
  const [[cart]] = await pool.query(`SELECT id FROM carts WHERE buyer_id = ? LIMIT 1`, [buyerId])
  if (!cart) return emptyCartPayload()

  const [rows] = await pool.query(
    `SELECT ci.id AS itemId, ci.product_id AS productId, ci.quantity, ci.updated_at AS updatedAt,
            p.seller_id AS sellerId, p.slug, p.title, p.price_paise AS pricePaise,
            p.stock_on_hand AS stockOnHand, p.reserved_qty AS reservedQty,
            p.status, p.published_at AS publishedAt, p.brand_id AS brandId,
            c.name AS categoryName, c.active AS categoryActive,
            b.name AS brandName, b.active AS brandActive,
            sp.store_name AS storeName, sp.state_code AS sellerStateCode, sp.kyc_status AS sellerKycStatus,
            u.status AS sellerUserStatus,
            EXISTS (
              SELECT 1 FROM seller_categories sc
              WHERE sc.seller_id = p.seller_id AND sc.category_id = p.category_id AND sc.status = 'approved'
            ) AS sellerCategoryApproved
     FROM cart_items ci
     INNER JOIN products p ON p.id = ci.product_id
     INNER JOIN categories c ON c.id = p.category_id
     LEFT JOIN brands b ON b.id = p.brand_id
     INNER JOIN seller_profiles sp ON sp.id = p.seller_id
     INNER JOIN users u ON u.id = sp.user_id
     WHERE ci.cart_id = ?
     ORDER BY sp.store_name ASC, ci.created_at ASC, ci.id ASC`,
    [cart.id],
  )

  if (!rows.length) {
    return { ...emptyCartPayload(), cartId: cart.id }
  }

  const productIds = rows.map((r) => r.productId)
  const [imageRows] = await pool.query(
    `SELECT id, product_id AS productId, alt_text AS altText
     FROM product_images
     WHERE product_id IN (?)
     ORDER BY sort_order ASC, id ASC`,
    [productIds],
  )
  const primaryImageByProduct = new Map()
  for (const img of imageRows) {
    if (!primaryImageByProduct.has(img.productId)) {
      primaryImageByProduct.set(img.productId, img)
    }
  }

  const groupsMap = new Map()
  let totalQuantity = 0
  let validItemCount = 0
  let unavailableItemCount = 0
  let subtotalPaise = 0

  for (const row of rows) {
    const qty = Number(row.quantity)
    const unitPricePaise = Number(row.pricePaise)
    const eligibility = evaluateProductPurchaseEligibility({
      status: row.status,
      publishedAt: row.publishedAt,
      sellerKycStatus: row.sellerKycStatus,
      sellerUserStatus: row.sellerUserStatus,
      categoryActive: Boolean(row.categoryActive),
      brandId: row.brandId,
      brandActive: row.brandId === null ? true : Boolean(row.brandActive),
      sellerCategoryApproved: Boolean(row.sellerCategoryApproved),
      stockOnHand: Number(row.stockOnHand),
      reservedQty: Number(row.reservedQty),
      pricePaise: unitPricePaise,
    })

    let isAvailable = true
    let availabilityReason = null
    if (!eligibility.isVisible) {
      isAvailable = false
      availabilityReason = 'This product is no longer publicly available.'
    } else if (eligibility.availableQty <= 0) {
      isAvailable = false
      availabilityReason = 'Currently out of stock.'
    } else if (qty > eligibility.availableQty) {
      isAvailable = false
      availabilityReason = `Only ${eligibility.availableQty} unit(s) currently available.`
    } else if (!eligibility.isPurchasable) {
      isAvailable = false
      availabilityReason = 'Currently unavailable for purchase.'
    }

    const lineTotalPaise = isAvailable ? unitPricePaise * qty : 0
    totalQuantity += qty
    if (isAvailable) {
      validItemCount += 1
      subtotalPaise += lineTotalPaise
    } else {
      unavailableItemCount += 1
    }

    const img = primaryImageByProduct.get(row.productId) || null
    const item = {
      id: row.itemId,
      productId: row.productId,
      slug: row.slug,
      title: row.title,
      categoryName: row.categoryName,
      brandName: row.brandName || null,
      quantity: qty,
      unitPricePaise,
      lineTotalPaise,
      availableQty: eligibility.availableQty,
      isAvailable,
      availabilityReason,
      primaryImageUrl:
        eligibility.isVisible && img
          ? `/api/v1/catalog/products/${row.slug}/images/${img.id}/content`
          : null,
      primaryImageAlt: img?.altText || row.title,
    }

    if (!groupsMap.has(row.sellerId)) {
      groupsMap.set(row.sellerId, {
        sellerId: row.sellerId,
        storeName: row.storeName,
        sellerStateCode: row.sellerStateCode,
        sellerSubtotalPaise: 0,
        items: [],
      })
    }
    const group = groupsMap.get(row.sellerId)
    group.items.push(item)
    group.sellerSubtotalPaise += lineTotalPaise
  }

  return {
    cartId: cart.id,
    sellerGroups: [...groupsMap.values()],
    summary: {
      totalLines: rows.length,
      totalQuantity,
      validItemCount,
      unavailableItemCount,
      isCartValid: rows.length > 0 && unavailableItemCount === 0,
      subtotalPaise,
      shippingPolicy: 'free_demo',
      shippingPaise: 0,
      indicativeTotalPaise: subtotalPaise,
      note: 'Indicative cart total only. Stock is not reserved and final price/stock are revalidated at checkout.',
    },
  }
}
