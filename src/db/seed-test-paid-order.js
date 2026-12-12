import 'dotenv/config'
import mysql from 'mysql2/promise'
import { buildDbSecurityOptions } from '../config/db-security.js'
import { hashPassword } from '../modules/auth/password.js'
import { finalizeCapturedPayment } from '../modules/payments/payment-finalization.service.js'

const TARGET_DB = (process.env.TEST_DB_NAME || '').trim()
if (TARGET_DB !== 'aminoweb_test') {
  console.error('REFUSING TO RUN: TEST_DB_NAME must be set to aminoweb_test. Never insert fake paid orders into aminoweb.')
  process.exit(1)
}

async function run() {
  const pool = await mysql.createPool({
    host: process.env.TEST_DB_HOST || process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.TEST_DB_PORT || process.env.DB_PORT || 3306),
    user: process.env.TEST_DB_USER || process.env.DB_USER,
    password: process.env.TEST_DB_PASSWORD || process.env.DB_PASSWORD,
    database: TARGET_DB,
    ...buildDbSecurityOptions(process.env, { preferTestEnv: true }),
  })

  try {
    const [[{ db }]] = await pool.query('SELECT DATABASE() AS db')
    if (db !== 'aminoweb_test') {
      throw new Error(`REFUSING TO RUN: SELECT DATABASE() returned '${db}', expected 'aminoweb_test'.`)
    }

    const ts = Date.now()
    const pwHash = await hashPassword('TestOrderPass#123')

    const [catRows] = await pool.query(`SELECT id FROM categories WHERE active = 1 ORDER BY id ASC LIMIT 1`)
    const categoryId = catRows[0]?.id
    if (!categoryId) {
      throw new Error('No active category found in aminoweb_test. Run seed first.')
    }

    const [buyerRes] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'buyer', 'active', 'Synthetic Test Buyer', NOW(3))`,
      [`seed-buyer-${ts}@aminoweb.local`, pwHash],
    )
    const buyerId = buyerRes.insertId

    const [s1User] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'seller', 'active', 'Synthetic Seller One', NOW(3))`,
      [`seed-seller1-${ts}@aminoweb.local`, pwHash],
    )
    const [s2User] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
       VALUES (?, ?, 'seller', 'active', 'Synthetic Seller Two', NOW(3))`,
      [`seed-seller2-${ts}@aminoweb.local`, pwHash],
    )

    const [sp1] = await pool.execute(
      `INSERT INTO seller_profiles (user_id, store_name, store_slug, business_name, business_type, state_code, kyc_status, kyc_submission_version)
       VALUES (?, ?, ?, ?, 'private_limited', 'MH', 'approved', 1)`,
      [s1User.insertId, `Seed Solar One ${ts}`, `seed-solar-1-${ts}`, `Seed Solar One Pvt Ltd ${ts}`],
    )
    const [sp2] = await pool.execute(
      `INSERT INTO seller_profiles (user_id, store_name, store_slug, business_name, business_type, state_code, kyc_status, kyc_submission_version)
       VALUES (?, ?, ?, ?, 'private_limited', 'GJ', 'approved', 1)`,
      [s2User.insertId, `Seed Solar Two ${ts}`, `seed-solar-2-${ts}`, `Seed Solar Two Pvt Ltd ${ts}`],
    )

    const [p1] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, 'Synthetic seed panel', 1500000, 10, 2, 'approved', NOW(3))`,
      [sp1.insertId, categoryId, `Seed Panel ${ts}`, `seed-panel-${ts}`, `SEED-P1-${ts}`],
    )
    const [p2] = await pool.execute(
      `INSERT INTO products (seller_id, category_id, title, slug, sku, description, price_paise, stock_on_hand, reserved_qty, status, published_at)
       VALUES (?, ?, ?, ?, ?, 'Synthetic seed inverter', 2500000, 8, 1, 'approved', NOW(3))`,
      [sp2.insertId, categoryId, `Seed Inverter ${ts}`, `seed-inv-${ts}`, `SEED-P2-${ts}`],
    )

    const orderNo = `AW-SEED-${ts}`
    const [ord] = await pool.execute(
      `INSERT INTO orders (order_no, buyer_id, address_snapshot, currency, item_subtotal_paise, shipping_total_paise, grand_total_paise, payment_state, idempotency_key)
       VALUES (?, ?, ?, 'INR', 5500000, 0, 5500000, 'pending', ?)`,
      [orderNo, buyerId, JSON.stringify({ recipientName: 'Synthetic Test Buyer', city: 'Pune', pincode: '411001' }), `seed-idem-${ts}`],
    )
    const orderId = ord.insertId

    const [so1] = await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
       VALUES (?, ?, ?, 'awaiting_payment', 3000000, 0, 500, 150000, 2850000)`,
      [orderId, sp1.insertId, `${orderNo}-S1`],
    )
    const [so2] = await pool.execute(
      `INSERT INTO seller_orders (order_id, seller_id, suborder_no, status, item_subtotal_paise, shipping_total_paise, commission_bps, commission_paise, seller_earning_paise)
       VALUES (?, ?, ?, 'awaiting_payment', 2500000, 0, 500, 125000, 2375000)`,
      [orderId, sp2.insertId, `${orderNo}-S2`],
    )

    await pool.execute(
      `INSERT INTO order_items (seller_order_id, product_id, title_snapshot, sku_snapshot, unit_price_paise, quantity, line_total_paise)
       VALUES (?, ?, ?, ?, 1500000, 2, 3000000), (?, ?, ?, ?, 2500000, 1, 2500000)`,
      [so1.insertId, p1.insertId, `Seed Panel ${ts}`, `SEED-P1-${ts}`, so2.insertId, p2.insertId, `Seed Inverter ${ts}`, `SEED-P2-${ts}`],
    )

    const expiresAt = new Date(Date.now() + 15 * 60 * 1000)
    await pool.execute(
      `INSERT INTO inventory_reservations (order_id, product_id, quantity, status, expires_at)
       VALUES (?, ?, 2, 'active', ?), (?, ?, 1, 'active', ?)`,
      [orderId, p1.insertId, expiresAt, orderId, p2.insertId, expiresAt],
    )

    const [payRes] = await pool.execute(
      `INSERT INTO payments (order_id, provider, provider_order_id, amount_paise, currency, status)
       VALUES (?, 'razorpay', ?, 5500000, 'INR', 'created')`,
      [orderId, `order_rzp_seed_${ts}`],
    )

    const fin = await finalizeCapturedPayment(pool, {
      orderId,
      paymentId: payRes.insertId,
      providerOrderId: `order_rzp_seed_${ts}`,
      providerPaymentId: `pay_rzp_seed_${ts}`,
      amountPaise: 5500000,
      currency: 'INR',
      capturedAt: new Date(),
      actorId: null,
      source: 'seed_test_paid_order',
    })

    console.log('Seeded synthetic paid multi-seller order in aminoweb_test:', {
      orderId,
      orderNo,
      sellerOrderIds: [so1.insertId, so2.insertId],
      outcome: fin.outcome,
    })
  } finally {
    await pool.end()
  }
}

run().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
