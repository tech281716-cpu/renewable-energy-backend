import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPool } from '../config/database.js'

const dbDir = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(dbDir, '../..')

dotenv.config({ path: path.join(backendDir, '.env') })

const REQUIRED_TABLES = [
  'schema_migrations',
  'users',
  'sessions',
  'seller_profiles',
  'seller_documents',
  'seller_categories',
  'seller_category_requests',
  'categories',
  'brands',
  'products',
  'product_images',
  'product_specifications',
  'addresses',
  'carts',
  'cart_items',
  'orders',
  'seller_orders',
  'seller_order_events',
  'seller_order_refund_obligations',
  'order_items',
  'inventory_reservations',
  'shipments',
  'payments',
  'payment_events',
  'payment_exceptions',
  'subsidy_schemes',
  'subsidy_states',
  'product_subsidies',
  'notifications',
  'audit_logs',
  'settings',
  'wishlists',
  'product_reviews',
]

const pool = createPool()

try {
  const [versionRows] = await pool.query('SELECT VERSION() AS version')
  const [tableRows] = await pool.query(
    `SELECT TABLE_NAME AS tableName FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`,
  )
  const existingTables = new Set(tableRows.map((r) => r.tableName))
  const missingTables = REQUIRED_TABLES.filter((t) => !existingTables.has(t))

  const [fkRows] = await pool.query(
    `SELECT COUNT(*) AS fkCount FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()`,
  )
  const [uqRows] = await pool.query(
    `SELECT COUNT(*) AS uqCount FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'UNIQUE'`,
  )
  const [idxRows] = await pool.query(
    `SELECT COUNT(DISTINCT INDEX_NAME) AS idxCount FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME <> 'PRIMARY'`,
  )
  const [migRows] = await pool.query('SELECT version, applied_at FROM schema_migrations ORDER BY version')
  const [catRows] = await pool.query('SELECT id, name, slug, sort_order, active FROM categories ORDER BY sort_order ASC')
  const [grantRows] = await pool.query('SHOW GRANTS FOR CURRENT_USER()')

  // Disposable constraint check inside a rolled-back transaction
  const conn = await pool.getConnection()
  let constraintCheck = 'not_run'
  try {
    await conn.beginTransaction()
    let fkRejected = false
    try {
      await conn.query(
        `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (999999999, REPEAT('a', 64), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 HOUR))`,
      )
    } catch (err) {
      if ([1216, 1452].includes(err?.errno)) {
        fkRejected = true
      } else {
        console.error('Constraint probe error:', {
          code: err?.code,
          errno: err?.errno,
          message: err?.sqlMessage ?? err?.message,
        })
      }
    }
    await conn.rollback()
    constraintCheck = fkRejected ? 'PASS (FK rejected orphan session; rolled back)' : 'FAIL'
  } finally {
    conn.release()
  }

  console.log(
    JSON.stringify(
      {
        mysqlVersion: versionRows[0]?.version,
        tableCount: existingTables.size,
        missingTables,
        foreignKeys: fkRows[0]?.fkCount,
        uniqueConstraints: uqRows[0]?.uqCount,
        nonPrimaryIndexes: idxRows[0]?.idxCount,
        appliedMigrations: migRows.map((m) => m.version),
        seededCategories: catRows.map((c) => ({ name: c.name, slug: c.slug, active: Boolean(c.active) })),
        constraintCheck,
        grants: grantRows,
      },
      null,
      2,
    ),
  )

  if (missingTables.length > 0 || !constraintCheck.startsWith("PASS")) process.exitCode = 1
} finally {
  await pool.end()
}
