import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { buildDbSecurityOptions } from '../config/db-security.js'
import { createPrivateStorage } from '../services/storage/private-storage.js'

const dbDir = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(dbDir, '../..')
const defaultOutputDir = path.join(backendDir, 'database', 'deployment-seed')

dotenv.config({ path: path.join(backendDir, '.env') })

async function tableExists(pool, tableName) {
  const [rows] = await pool.query(
    `SELECT 1 AS ok FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1`,
    [tableName],
  )
  return Array.isArray(rows) && rows.length > 0
}

export async function exportDeploymentSeed({
  pool,
  storage,
  outputDir = defaultOutputDir,
  version = process.env.DEPLOYMENT_SEED_VERSION || 'local-v1',
} = {}) {
  const [[dbRow]] = await pool.query('SELECT DATABASE() AS db')
  const sourceDatabase = dbRow?.db || 'unknown'
  if (sourceDatabase !== 'aminoweb') {
    throw new Error(`Export aborted: expected source database "aminoweb", got "${sourceDatabase}".`)
  }

  const [[reservedRow]] = await pool.query(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(reserved_qty), 0) AS totalReserved FROM products WHERE reserved_qty > 0`,
  )
  const nonzeroReservedCount = Number(reservedRow?.cnt || 0)
  const totalReservedQty = Number(reservedRow?.totalReserved || 0)

  const [categories] = await pool.query(
    `SELECT id, name, slug, description, sort_order AS sortOrder, active
     FROM categories WHERE active = TRUE ORDER BY id ASC`,
  )
  const [brands] = await pool.query(
    `SELECT id, name, slug, active FROM brands WHERE active = TRUE ORDER BY id ASC`,
  )
  const [settings] = await pool.query(
    `SELECT setting_key AS settingKey, setting_value AS settingValue
     FROM settings
     WHERE setting_key IN ('default_commission_bps')
     ORDER BY setting_key ASC`,
  )
  const [subsidySchemes] = await pool.query(
    `SELECT id, name, slug, authority, summary, eligibility, amount_text AS amountText, official_url AS officialUrl, last_verified_at AS lastVerifiedAt, active
     FROM subsidy_schemes WHERE active = TRUE ORDER BY id ASC`,
  )
  const [subsidyStates] = await pool.query(
    `SELECT ss.scheme_id AS schemeId, ss.state_code AS stateCode
     FROM subsidy_states ss
     INNER JOIN subsidy_schemes s ON s.id = ss.scheme_id
     WHERE s.active = TRUE
     ORDER BY ss.scheme_id ASC, ss.state_code ASC`,
  )

  const [sellerProfiles] = await pool.query(
    `SELECT sp.id, sp.user_id AS userId, sp.store_name AS storeName, sp.store_slug AS storeSlug,
            sp.business_name AS businessName, sp.business_type AS businessType,
            sp.state_code AS stateCode, sp.service_region AS serviceRegion,
            sp.kyc_status AS kycStatus, sp.kyc_submission_version AS kycSubmissionVersion
     FROM seller_profiles sp
     INNER JOIN users u ON u.id = sp.user_id
     WHERE sp.kyc_status = 'approved' AND u.status = 'active'
     ORDER BY sp.id ASC`,
  )
  const sellerUserIds = [...new Set(sellerProfiles.map((s) => s.userId))]
  const sellerIds = sellerProfiles.map((s) => s.id)

  const [sellerCategories] = sellerIds.length
    ? await pool.query(
        `SELECT seller_id AS sellerId, category_id AS categoryId, status
         FROM seller_categories
         WHERE seller_id IN (?) AND status = 'approved'
         ORDER BY seller_id ASC, category_id ASC`,
        [sellerIds],
      )
    : [[]]

  const [products] = sellerIds.length
    ? await pool.query(
        `SELECT p.id, p.seller_id AS sellerId, p.category_id AS categoryId, p.brand_id AS brandId,
                p.title, p.slug, p.sku, p.short_summary AS shortSummary, p.description,
                p.price_paise AS pricePaise, p.stock_on_hand AS stockOnHand, p.reserved_qty AS reservedQty,
                p.warranty_months AS warrantyMonths, p.capacity_value AS capacityValue, p.capacity_unit AS capacityUnit,
                p.status, p.published_at AS publishedAt
         FROM products p
         WHERE p.seller_id IN (?) AND p.status = 'approved' AND p.published_at IS NOT NULL
         ORDER BY p.id ASC`,
        [sellerIds],
      )
    : [[]]
  const productIds = products.map((p) => p.id)

  const [productSpecifications] = productIds.length
    ? await pool.query(
        `SELECT product_id AS productId, spec_key AS specKey, spec_value AS specValue, unit, sort_order AS sortOrder
         FROM product_specifications WHERE product_id IN (?) ORDER BY product_id ASC, sort_order ASC, id ASC`,
        [productIds],
      )
    : [[]]

  const [productImages] = productIds.length
    ? await pool.query(
        `SELECT id, product_id AS productId, object_key AS objectKey, alt_text AS altText, sort_order AS sortOrder
         FROM product_images WHERE product_id IN (?) ORDER BY product_id ASC, sort_order ASC, id ASC`,
        [productIds],
      )
    : [[]]

  const [productSubsidies] = productIds.length
    ? await pool.query(
        `SELECT product_id AS productId, scheme_id AS schemeId, review_status AS reviewStatus
         FROM product_subsidies WHERE product_id IN (?) AND review_status = 'approved'
         ORDER BY product_id ASC, scheme_id ASC`,
        [productIds],
      )
    : [[]]

  // Sanitized synthetic users (sellers only; no real customer PII or real password hashes)
  const [users] = sellerUserIds.length
    ? await pool.query(
        `SELECT id, email, full_name AS fullName, role, status
         FROM users WHERE id IN (?) ORDER BY id ASC`,
        [sellerUserIds],
      )
    : [[]]

  const hasWishlists = await tableExists(pool, 'wishlists')
  const hasReviews = await tableExists(pool, 'product_reviews')

  // Copy referenced product images into outputDir/assets and compute SHA-256
  const assetsDir = path.join(outputDir, 'assets')
  await fs.mkdir(assetsDir, { recursive: true })
  const assetManifest = []
  for (const img of productImages) {
    const buf = await storage.readDocument(img.objectKey)
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
    const safeRel = img.objectKey.replace(/\\/g, '/').replace(/^\/+/, '')
    const destPath = path.join(assetsDir, safeRel)
    await fs.mkdir(path.dirname(destPath), { recursive: true })
    await fs.writeFile(destPath, buf)
    assetManifest.push({
      imageId: img.id,
      productId: img.productId,
      objectKey: safeRel,
      sha256,
      sizeBytes: buf.length,
    })
  }

  const dataset = {
    version,
    exportedAt: new Date().toISOString(),
    sourceDatabase,
    schemaCapabilities: {
      wishlists: hasWishlists,
      productReviews: hasReviews,
    },
    nonzeroReservedProducts: nonzeroReservedCount,
    totalReservedQty,
    counts: {
      categories: categories.length,
      brands: brands.length,
      users: users.length,
      sellerProfiles: sellerProfiles.length,
      sellerCategories: sellerCategories.length,
      products: products.length,
      productSpecifications: productSpecifications.length,
      productImages: productImages.length,
      subsidySchemes: subsidySchemes.length,
      productSubsidies: productSubsidies.length,
      assets: assetManifest.length,
    },
    assets: assetManifest,
    data: {
      settings,
      categories,
      brands,
      users,
      sellerProfiles,
      sellerCategories,
      subsidySchemes,
      subsidyStates,
      products,
      productSpecifications,
      productImages,
      productSubsidies,
    },
  }

  await fs.mkdir(outputDir, { recursive: true })
  const datasetPath = path.join(outputDir, 'dataset.json')
  await fs.writeFile(datasetPath, JSON.stringify(dataset, null, 2), 'utf8')
  return { datasetPath, counts: dataset.counts, schemaCapabilities: dataset.schemaCapabilities }
}

async function runCli() {
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    database: process.env.DB_NAME || 'aminoweb',
    user: process.env.DB_USER || 'aminoweb_app',
    password: process.env.DB_PASSWORD || '',
    connectionLimit: 2,
    ...buildDbSecurityOptions(process.env),
  })
  const storage = createPrivateStorage()
  try {
    const result = await exportDeploymentSeed({ pool, storage })
    console.info('Deployment seed export completed:', result)
  } finally {
    await pool.end()
  }
}

const currentFile = path.resolve(fileURLToPath(import.meta.url))
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((err) => {
    console.error('Deployment seed export failed:', err.message)
    process.exit(1)
  })
}
