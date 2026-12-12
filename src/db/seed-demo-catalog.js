import 'dotenv/config'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql from 'mysql2/promise'
import { buildDbSecurityOptions } from '../config/db-security.js'
import { hashPassword } from '../modules/auth/password.js'
import { createPrivateStorage } from '../services/storage/private-storage.js'
import { DEMO_BRANDS, DEMO_PRODUCTS, DEMO_SELLERS } from './demo-catalog-data.js'
import { generateDemoProductPng } from './demo-image-generator.js'

export function assertDemoSeedAllowed(env = process.env) {
  if (env.NODE_ENV === 'production') {
    throw new Error('REFUSING TO RUN: Demo seed is strictly blocked when NODE_ENV=production.')
  }
  const railwayEnv = (env.RAILWAY_ENVIRONMENT_NAME || env.APP_ENV || '').trim().toLowerCase()
  if (railwayEnv === 'production' || railwayEnv === 'prod') {
    throw new Error(`REFUSING TO RUN: Demo seed is strictly blocked in production environment '${railwayEnv}'.`)
  }
  if (env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('REFUSING TO RUN: Set ALLOW_DEMO_SEED=true explicitly to confirm seeding a development/demo database.')
  }
  const dbHost = (env.DB_HOST || '127.0.0.1').trim().toLowerCase()
  const isLocal = dbHost === '127.0.0.1' || dbHost === 'localhost'
  if (!isLocal) {
    if (env.ALLOW_REMOTE_DEMO_SEED !== 'true') {
      throw new Error(`REFUSING TO RUN: DB_HOST '${dbHost}' is not local. Set ALLOW_REMOTE_DEMO_SEED=true and DEMO_TARGET_DB=<DB_NAME> for authorized remote demo provisioning.`)
    }
    if (env.DEMO_ENV_CONFIRMED !== 'isolated_demo') {
      throw new Error('REFUSING TO RUN: Remote demo seed requires DEMO_ENV_CONFIRMED=isolated_demo.')
    }
    const dbName = (env.DB_NAME || '').trim()
    const targetConfirm = (env.DEMO_TARGET_DB || '').trim()
    if (!dbName || targetConfirm !== dbName) {
      throw new Error(`REFUSING TO RUN: Remote demo seed requires DEMO_TARGET_DB to match DB_NAME ('${dbName}').`)
    }
  }
}

export async function seedDemoCatalog({ pool, storage = createPrivateStorage(), env = process.env } = {}) {
  assertDemoSeedAllowed(env)

  const conn = await pool.getConnection()
  const createdImageKeys = []

  try {
    await conn.beginTransaction()

    const [[adminRow]] = await conn.query(
      `SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id ASC LIMIT 1`,
    )
    if (!adminRow) {
      throw new Error('No active admin user found. Run `npm run admin:create` first so demo seller permissions have a valid approved_by actor.')
    }
    const adminUserId = Number(adminRow.id)

    const [catRows] = await conn.query(`SELECT id, slug FROM categories WHERE active = 1`)
    const categoryBySlug = new Map(catRows.map((c) => [c.slug, Number(c.id)]))
    for (const reqSlug of ['solar-panels', 'inverters', 'batteries', 'accessories']) {
      if (!categoryBySlug.has(reqSlug)) {
        throw new Error(`Required active category '${reqSlug}' is missing. Run \`npm run seed\` first.`)
      }
    }

    // 1. Idempotent demo brands
    const brandBySlug = new Map()
    for (const brand of DEMO_BRANDS) {
      await conn.execute(
        `INSERT INTO brands (name, slug, active)
         VALUES (?, ?, 1)
         ON DUPLICATE KEY UPDATE name = VALUES(name), active = 1`,
        [brand.name, brand.slug],
      )
      const [[bRow]] = await conn.query(`SELECT id FROM brands WHERE slug = ? LIMIT 1`, [brand.slug])
      brandBySlug.set(brand.slug, Number(bRow.id))
    }

    // 2. Idempotent synthetic demo sellers + approved seller_categories (no fake KYC docs)
    const sellerProfileByKey = new Map()
    const demoPasswordHash = await hashPassword(`DemoSeller#${crypto.randomBytes(12).toString('hex')}`)

    for (const seller of DEMO_SELLERS) {
      const [[existingUser]] = await conn.query(`SELECT id FROM users WHERE email = ? LIMIT 1`, [seller.email])
      let sellerUserId
      if (existingUser) {
        sellerUserId = Number(existingUser.id)
      } else {
        const [uRes] = await conn.execute(
          `INSERT INTO users (email, password_hash, role, status, full_name, email_verified_at)
           VALUES (?, ?, 'seller', 'active', ?, NOW(3))`,
          [seller.email, demoPasswordHash, seller.fullName],
        )
        sellerUserId = Number(uRes.insertId)
      }

      const [[existingProfile]] = await conn.query(
        `SELECT id FROM seller_profiles WHERE user_id = ? LIMIT 1`,
        [sellerUserId],
      )
      let sellerProfileId
      if (existingProfile) {
        sellerProfileId = Number(existingProfile.id)
      } else {
        const [spRes] = await conn.execute(
          `INSERT INTO seller_profiles
            (user_id, store_name, store_slug, business_name, business_type, gstin, state_code, service_region, kyc_status, reviewed_by, reviewed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, NOW(3))`,
          [
            sellerUserId,
            seller.storeName,
            seller.storeSlug,
            seller.businessName,
            seller.businessType,
            seller.gstin,
            seller.stateCode,
            seller.serviceRegion,
            adminUserId,
          ],
        )
        sellerProfileId = Number(spRes.insertId)
      }

      sellerProfileByKey.set(seller.key, sellerProfileId)

      for (const catSlug of seller.categories) {
        const catId = categoryBySlug.get(catSlug)
        await conn.execute(
          `INSERT INTO seller_categories (seller_id, category_id, status, approved_by, approved_at)
           VALUES (?, ?, 'approved', ?, NOW(3))
           ON DUPLICATE KEY UPDATE status = 'approved', approved_by = VALUES(approved_by), approved_at = NOW(3)`,
          [sellerProfileId, catId, adminUserId],
        )
      }
    }

    // 3. Idempotent 30 demo products + specs + locally stored PNG images
    let createdCount = 0
    let skippedExistingCount = 0
    let imagesCreatedCount = 0

    for (let idx = 0; idx < DEMO_PRODUCTS.length; idx += 1) {
      const item = DEMO_PRODUCTS[idx]
      const sellerId = sellerProfileByKey.get(item.sellerKey)
      const categoryId = categoryBySlug.get(item.categorySlug)
      const brandId = brandBySlug.get(item.brandSlug) || null

      const [[existingProd]] = await conn.query(`SELECT id FROM products WHERE slug = ? LIMIT 1`, [item.slug])
      let productId
      if (existingProd) {
        productId = Number(existingProd.id)
        skippedExistingCount += 1
      } else {
        const [pRes] = await conn.execute(
          `INSERT INTO products
            (seller_id, category_id, brand_id, sku, slug, title, short_summary, description,
             price_paise, stock_on_hand, reserved_qty, warranty_months, capacity_value, capacity_unit,
             status, reviewed_by, reviewed_at, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'approved', ?, NOW(3), NOW(3))`,
          [
            sellerId,
            categoryId,
            brandId,
            item.sku,
            item.slug,
            item.title,
            item.shortSummary,
            item.description,
            item.pricePaise,
            item.stockOnHand,
            item.warrantyMonths,
            item.capacityValue,
            item.capacityUnit,
            adminUserId,
          ],
        )
        productId = Number(pRes.insertId)
        createdCount += 1
      }

      for (let sIdx = 0; sIdx < item.specs.length; sIdx += 1) {
        const spec = item.specs[sIdx]
        await conn.execute(
          `INSERT INTO product_specifications (product_id, spec_key, spec_value, sort_order)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE spec_value = VALUES(spec_value), sort_order = VALUES(sort_order)`,
          [productId, spec.specKey, spec.specValue, sIdx],
        )
      }

      const [existingImgs] = await conn.query(`SELECT id FROM product_images WHERE product_id = ? LIMIT 1`, [productId])
      if (existingImgs.length === 0) {
        const pngBuffer = generateDemoProductPng({ categorySlug: item.categorySlug, variantIndex: idx })
        const objectKey = await storage.saveProductImage({ productId, buffer: pngBuffer, ext: 'png' })
        createdImageKeys.push(objectKey)
        await conn.execute(
          `INSERT INTO product_images (product_id, object_key, alt_text, sort_order)
           VALUES (?, ?, ?, 0)`,
          [productId, objectKey, `${item.title} product illustration`],
        )
        imagesCreatedCount += 1
      }
    }

    await conn.commit()

    return {
      sellers: DEMO_SELLERS.length,
      brands: DEMO_BRANDS.length,
      totalProductsDefined: DEMO_PRODUCTS.length,
      productsCreated: createdCount,
      productsPreserved: skippedExistingCount,
      imagesCreated: imagesCreatedCount,
    }
  } catch (err) {
    await conn.rollback().catch(() => {})
    for (const key of createdImageKeys) {
      await storage.deleteDocument(key).catch(() => {})
    }
    throw err
  } finally {
    conn.release()
  }
}

async function runCli() {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'aminoweb',
    ...buildDbSecurityOptions(process.env),
  })

  try {
    const summary = await seedDemoCatalog({ pool })
    console.log('Demo catalog seed completed:', summary)
  } finally {
    await pool.end()
  }
}

const currentFile = path.resolve(fileURLToPath(import.meta.url))
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
}
