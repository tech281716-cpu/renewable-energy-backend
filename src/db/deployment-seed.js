import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { buildDbSecurityOptions } from '../config/db-security.js'
import { hashPassword } from '../modules/auth/password.js'
import { createPrivateStorage } from '../services/storage/private-storage.js'

const dbDir = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(dbDir, '../..')
const defaultSeedDir = path.join(backendDir, 'database', 'deployment-seed')

dotenv.config({ path: path.join(backendDir, '.env') })

const DEMO_PLACEHOLDER_HASH =
  'scrypt$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000'

export async function runDeploymentSeedIfEnabled({
  pool,
  storage,
  seedDir = defaultSeedDir,
  env = process.env,
  logger = console,
} = {}) {
  const enabled = String(env.AUTO_DEPLOYMENT_SEED || 'false').toLowerCase() === 'true'
  if (!enabled) {
    logger.info(JSON.stringify({ event: 'deployment_seed_skipped', reason: 'disabled' }))
    return { executed: false, reason: 'disabled' }
  }

  if (String(env.DEPLOYMENT_SEED_ENV_CONFIRMED || '') !== 'isolated_demo') {
    throw new Error(
      'Deployment seeding aborted: DEPLOYMENT_SEED_ENV_CONFIRMED must equal "isolated_demo" when AUTO_DEPLOYMENT_SEED=true.',
    )
  }

  const targetVersion = String(env.DEPLOYMENT_SEED_VERSION || 'local-v1').trim()
  const mode = String(env.DEPLOYMENT_SEED_MODE || 'insert_missing').trim()
  const datasetPath = path.join(seedDir, 'dataset.json')

  let raw
  try {
    raw = await fs.readFile(datasetPath, 'utf8')
  } catch (err) {
    throw new Error(`Deployment seed dataset missing at ${datasetPath}: ${err.message}`)
  }

  const dataset = JSON.parse(raw)
  if (dataset.version !== targetVersion) {
    throw new Error(
      `Deployment seed version mismatch: requested "${targetVersion}", dataset has "${dataset.version}".`,
    )
  }

  const conn = await pool.getConnection()
  const leaseName = 'aminoweb_deployment_seed_lock'
  let leaseAcquired = false

  try {
    const [[leaseRow]] = await conn.query('SELECT GET_LOCK(?, 0) AS acquired', [leaseName])
    leaseAcquired = Number(leaseRow?.acquired) === 1
    if (!leaseAcquired) {
      throw new Error('Deployment seeding aborted: another seeding process holds the lock.')
    }

    const [stateRows] = await conn.query(
      `SELECT setting_value AS val FROM settings WHERE setting_key = 'deployment_seed_state' LIMIT 1`,
    )
    const rawState = stateRows[0]?.val
    let currentState = null
    if (rawState !== undefined && rawState !== null) {
      if (typeof rawState === 'string') {
        try {
          currentState = JSON.parse(rawState)
        } catch (err) {
          throw new Error(`Corrupt deployment_seed_state JSON in settings: ${err.message}`)
        }
      } else if (typeof rawState === 'object' && !Array.isArray(rawState)) {
        currentState = rawState
      } else {
        throw new Error('Invalid deployment_seed_state type in settings.')
      }
      if (!currentState || typeof currentState.version !== 'string' || !currentState.version.trim()) {
        throw new Error('Invalid deployment_seed_state structure in settings: missing version.')
      }
    }

    if (mode === 'dry_run') {
      return {
        executed: false,
        mode: 'dry_run',
        targetVersion,
        currentState,
        datasetCounts: dataset.counts,
      }
    }

    if (currentState?.version === targetVersion) {
      logger.info(
        JSON.stringify({ event: 'deployment_seed_skipped', reason: 'already_applied', version: targetVersion }),
      )
      return { executed: false, reason: 'already_applied', version: targetVersion }
    }

    // Verify & copy referenced product image assets into persistent storage first
    let assetsCopied = 0
    for (const asset of dataset.assets || []) {
      const srcPath = path.join(seedDir, 'assets', asset.objectKey)
      const buf = await fs.readFile(srcPath)
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex')
      if (actualSha !== asset.sha256) {
        throw new Error(`Asset SHA-256 mismatch for ${asset.objectKey}`)
      }
      const destPath = path.join(storage.rootDir, asset.objectKey)
      await fs.mkdir(path.dirname(destPath), { recursive: true })
      await fs.writeFile(destPath, buf)
      assetsCopied += 1
    }

    await conn.beginTransaction()
    const d = dataset.data

    for (const c of d.categories || []) {
      await conn.query(
        `INSERT IGNORE INTO categories (id, name, slug, description, sort_order, active)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [c.id, c.name, c.slug, c.description ?? null, c.sortOrder ?? 0, Boolean(c.active)],
      )
    }

    for (const b of d.brands || []) {
      await conn.query(
        `INSERT IGNORE INTO brands (id, name, slug, active) VALUES (?, ?, ?, ?)`,
        [b.id, b.name, b.slug, Boolean(b.active)],
      )
    }

    const demoPassword = String(env.DEMO_SEED_ACCOUNT_PASSWORD || '').trim()
    const userPasswordHash =
      demoPassword.length >= 10 ? await hashPassword(demoPassword) : DEMO_PLACEHOLDER_HASH

    for (const u of d.users || []) {
      await conn.query(
        `INSERT IGNORE INTO users (id, email, full_name, password_hash, role, status, email_verified_at)
         VALUES (?, ?, ?, ?, ?, ?, NOW(3))`,
        [u.id, u.email, u.fullName, userPasswordHash, u.role, u.status],
      )
    }

    for (const sp of d.sellerProfiles || []) {
      await conn.query(
        `INSERT IGNORE INTO seller_profiles
          (id, user_id, store_name, store_slug, business_name, business_type, state_code, service_region, kyc_status, kyc_submission_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          sp.id,
          sp.userId,
          sp.storeName,
          sp.storeSlug,
          sp.businessName,
          sp.businessType || 'proprietorship',
          sp.stateCode,
          sp.serviceRegion ?? null,
          sp.kycStatus,
          sp.kycSubmissionVersion ?? 1,
        ],
      )
    }

    let [[adminUser]] = await conn.query(
      `SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1`,
    )
    if (!adminUser?.id && (d.sellerCategories || []).length > 0) {
      await conn.query(
        `INSERT IGNORE INTO users (email, full_name, password_hash, role, status, email_verified_at)
         VALUES ('demo-seed-approver@aminoweb.local', 'Demo Seed Approver', ?, 'admin', 'active', NOW(3))`,
        [DEMO_PLACEHOLDER_HASH],
      )
      ;[[adminUser]] = await conn.query(
        `SELECT id FROM users WHERE email = 'demo-seed-approver@aminoweb.local' AND role = 'admin' LIMIT 1`,
      )
    }
    const approverUserId = adminUser?.id || null
    if ((d.sellerCategories || []).length > 0 && !approverUserId) {
      throw new Error('Deployment seeding aborted: unable to resolve dedicated admin approver for seller_categories.')
    }

    for (const sc of d.sellerCategories || []) {
      const [existingSc] = await conn.query(
        `SELECT status, approved_by AS approvedBy FROM seller_categories WHERE seller_id = ? AND category_id = ? LIMIT 1`,
        [sc.sellerId, sc.categoryId],
      )
      if (existingSc.length > 0) {
        if (existingSc[0].status !== 'approved' || !existingSc[0].approvedBy) {
          throw new Error(
            `Deployment seed conflict: seller_categories (${sc.sellerId}, ${sc.categoryId}) has status=${existingSc[0].status}.`,
          )
        }
        continue
      }
      await conn.query(
        `INSERT INTO seller_categories (seller_id, category_id, status, approved_by, approved_at)
         VALUES (?, ?, 'approved', ?, NOW(3))`,
        [sc.sellerId, sc.categoryId, approverUserId],
      )
    }

    if ((d.sellerCategories || []).length > 0) {
      const sellerIds = [...new Set(d.sellerCategories.map((sc) => sc.sellerId))]
      const [[scCount]] = await conn.query(
        `SELECT COUNT(*) AS cnt FROM seller_categories WHERE seller_id IN (?) AND status = 'approved'`,
        [sellerIds],
      )
      if (Number(scCount?.cnt || 0) < d.sellerCategories.length) {
        throw new Error(
          `Deployment seed integrity check failed: expected ${d.sellerCategories.length} seller_categories, found ${scCount?.cnt || 0}.`,
        )
      }
    }

    for (const p of d.products || []) {
      await conn.query(
        `INSERT IGNORE INTO products
          (id, seller_id, category_id, brand_id, title, slug, sku, short_summary, description, price_paise, stock_on_hand, reserved_qty, warranty_months, capacity_value, capacity_unit, status, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          p.id,
          p.sellerId,
          p.categoryId,
          p.brandId ?? null,
          p.title,
          p.slug,
          p.sku,
          p.shortSummary ?? null,
          p.description,
          p.pricePaise,
          p.stockOnHand,
          p.reservedQty ?? 0,
          p.warrantyMonths ?? 12,
          p.capacityValue ?? null,
          p.capacityUnit ?? null,
          p.status,
          p.publishedAt ? new Date(p.publishedAt) : new Date(),
        ],
      )
    }

    for (const spec of d.productSpecifications || []) {
      await conn.query(
        `INSERT IGNORE INTO product_specifications (product_id, spec_key, spec_value, unit, sort_order)
         VALUES (?, ?, ?, ?, ?)`,
        [spec.productId, spec.specKey, spec.specValue, spec.unit ?? null, spec.sortOrder ?? 0],
      )
    }

    for (const img of d.productImages || []) {
      await conn.query(
        `INSERT IGNORE INTO product_images (id, product_id, object_key, alt_text, sort_order)
         VALUES (?, ?, ?, ?, ?)`,
        [img.id, img.productId, img.objectKey, img.altText ?? null, img.sortOrder ?? 0],
      )
    }

    if ((d.products || []).length > 0) {
      const productIds = d.products.map((p) => p.id)
      const [[pCount]] = await conn.query(`SELECT COUNT(*) AS cnt FROM products WHERE id IN (?)`, [productIds])
      if (Number(pCount?.cnt || 0) < productIds.length) {
        throw new Error(
          `Deployment seed integrity check failed: expected ${productIds.length} products, found ${pCount?.cnt || 0}.`,
        )
      }
    }

    const nextState = JSON.stringify({
      version: targetVersion,
      appliedAt: new Date().toISOString(),
      assetsCopied,
      counts: dataset.counts,
    })
    await conn.query(
      `INSERT INTO settings (setting_key, setting_value)
       VALUES ('deployment_seed_state', ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      [nextState],
    )

    await conn.commit()
    logger.info(
      JSON.stringify({ event: 'deployment_seed_applied', version: targetVersion, assetsCopied, counts: dataset.counts }),
    )
    return { executed: true, version: targetVersion, assetsCopied, counts: dataset.counts }
  } catch (err) {
    await conn.rollback().catch(() => {})
    throw err
  } finally {
    if (leaseAcquired) {
      await conn.query('SELECT RELEASE_LOCK(?)', [leaseName]).catch(() => {})
    }
    conn.release()
  }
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
    const result = await runDeploymentSeedIfEnabled({ pool, storage })
    console.info('Deployment seed result:', result)
  } finally {
    await pool.end()
  }
}

const currentFile = path.resolve(fileURLToPath(import.meta.url))
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((err) => {
    console.error('Deployment seed failed:', err.message)
    process.exit(1)
  })
}
