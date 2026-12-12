import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql from 'mysql2/promise'
import { buildDbSecurityOptions } from '../config/db-security.js'
import { loadSqlFiles } from './migration-lib.js'

const dbDir = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(dbDir, '../..')
const migrationsDir = path.join(backendDir, 'database', 'migrations')
const seedsDir = path.join(backendDir, 'database', 'seeds')

dotenv.config({ path: path.join(backendDir, '.env') })

export async function runSystemInitialization({
  migrationPool,
  appPool,
  migrationsPath = migrationsDir,
  seedsPath = seedsDir,
  logger = console,
} = {}) {
  const conn = await migrationPool.getConnection()
  let leaseAcquired = false
  const leaseName = 'aminoweb_db_init_lock'

  try {
    const [[dbRow]] = await conn.query('SELECT DATABASE() AS db, CURRENT_USER() AS cu')
    if (!dbRow?.db) {
      throw new Error('Initialization aborted: no target database selected.')
    }

    const [[leaseRow]] = await conn.query('SELECT GET_LOCK(?, 0) AS acquired', [leaseName])
    leaseAcquired = Number(leaseRow?.acquired) === 1
    if (!leaseAcquired) {
      throw new Error('Initialization aborted: another database initialization or migration is already running.')
    }

    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(120) NOT NULL,
        checksum_sha256 CHAR(64) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    `)

    const [appliedRows] = await conn.query('SELECT version, checksum_sha256 FROM schema_migrations ORDER BY version ASC')
    const appliedMap = new Map(appliedRows.map((row) => [row.version, row.checksum_sha256]))
    const migrations = await loadSqlFiles(migrationsPath)

    let appliedCount = 0
    let skippedCount = 0

    for (const migration of migrations) {
      const existingChecksum = appliedMap.get(migration.version)
      if (existingChecksum) {
        if (existingChecksum !== migration.checksum) {
          throw new Error(`Checksum mismatch for already-applied migration "${migration.version}".`)
        }
        skippedCount += 1
        continue
      }

      logger.info(`APPLY ${migration.version} (${migration.statements.length} statements)`)
      for (let i = 0; i < migration.statements.length; i += 1) {
        try {
          await conn.query(migration.statements[i])
        } catch (err) {
          if (err?.errno === 1419) {
            throw new Error(
              `Migration "${migration.version}" failed at statement #${i + 1} with ER_BINLOG_CREATE_ROUTINE_NEED_SUPER (1419). ` +
                'Stop and apply trigger statements using an authorized admin with a restricted DEFINER before retrying.',
              { cause: err },
            )
          }
          throw new Error(`Migration "${migration.version}" failed at statement #${i + 1}: ${err.message}`, { cause: err })
        }
      }

      await conn.execute('INSERT INTO schema_migrations (version, checksum_sha256) VALUES (?, ?)', [
        migration.version,
        migration.checksum,
      ])
      appliedCount += 1
    }

    // Required idempotent system seeds (never overwrite admin-managed settings or business data)
    const systemConn = appPool || conn
    const seeds = await loadSqlFiles(seedsPath)
    for (const seed of seeds) {
      for (const sql of seed.statements) {
        await systemConn.query(sql)
      }
    }

    return {
      database: dbRow.db,
      migrationsTotal: migrations.length,
      migrationsApplied: appliedCount,
      migrationsSkipped: skippedCount,
      systemSeedsApplied: seeds.length,
    }
  } finally {
    if (leaseAcquired) {
      await conn.query('SELECT RELEASE_LOCK(?)', [leaseName]).catch(() => {})
    }
    conn.release()
  }
}

async function runCli() {
  const adminUser = process.env.MIGRATION_DB_USER || process.env.DB_ADMIN_USER
  const adminPassword = process.env.MIGRATION_DB_PASSWORD ?? process.env.DB_ADMIN_PASSWORD
  if (!adminUser) {
    throw new Error('Initialization aborted: set MIGRATION_DB_USER (separate restricted migration account, not DB_USER).')
  }
  if (adminUser === process.env.DB_USER) {
    throw new Error('Initialization aborted: MIGRATION_DB_USER must not equal runtime DB_USER.')
  }

  const securityOptions = buildDbSecurityOptions(process.env)
  const migrationPool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    database: process.env.DB_NAME || 'aminoweb',
    user: adminUser,
    password: adminPassword ?? '',
    charset: 'UTF8MB4_GENERAL_CI',
    connectionLimit: 2,
    ...securityOptions,
  })

  try {
    const summary = await runSystemInitialization({ migrationPool })
    console.info('Database initialization completed:', summary)
  } finally {
    await migrationPool.end()
  }
}

const currentFile = path.resolve(fileURLToPath(import.meta.url))
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
}
