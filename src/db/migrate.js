import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql from 'mysql2/promise'
import { buildDbSecurityOptions } from '../config/db-security.js'
import { loadSqlFiles } from './migration-lib.js'

const dbDir = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(dbDir, '../..')
const migrationsDir = path.join(backendDir, 'database', 'migrations')

dotenv.config({ path: path.join(backendDir, '.env') })

const adminUser = process.env.MIGRATION_DB_USER || process.env.DB_ADMIN_USER
const adminPassword = process.env.MIGRATION_DB_PASSWORD ?? process.env.DB_ADMIN_PASSWORD

if (!adminUser) {
  console.error('Migration aborted: set MIGRATION_DB_USER (an authorized MySQL admin/migration account, not aminoweb_app).')
  process.exit(1)
}

if (adminUser === process.env.DB_USER) {
  console.error('Migration aborted: MIGRATION_DB_USER must not be the restricted runtime application user.')
  process.exit(1)
}

async function runMigrations() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    database: process.env.DB_NAME || 'aminoweb',
    user: adminUser,
    password: adminPassword ?? '',
    charset: 'UTF8MB4_GENERAL_CI',
    ...buildDbSecurityOptions(process.env),
  })

  try {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(120) NOT NULL,
        checksum_sha256 CHAR(64) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    `)

    const [appliedRows] = await connection.query('SELECT version, checksum_sha256 FROM schema_migrations ORDER BY version ASC')
    const appliedMap = new Map(appliedRows.map((row) => [row.version, row.checksum_sha256]))
    const migrations = await loadSqlFiles(migrationsDir)

    for (const migration of migrations) {
      const existingChecksum = appliedMap.get(migration.version)
      if (existingChecksum) {
        if (existingChecksum !== migration.checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration "${migration.version}". Refusing to continue; restore the file or inspect schema_migrations.`,
          )
        }
        console.info(`SKIP ${migration.version} (already applied)`)
        continue
      }

      console.info(`APPLY ${migration.version} (${migration.statements.length} statements)`)
      for (let idx = 0; idx < migration.statements.length; idx += 1) {
        const sql = migration.statements[idx]
        try {
          await connection.query(sql)
        } catch (err) {
          const safeCode = typeof err?.code === 'string' ? err.code : 'SQL_ERROR'
          const safeErrno = Number.isInteger(err?.errno) ? err.errno : 'unknown'
          console.error(
            `FAILED ${migration.version} at statement #${idx + 1} (${safeCode}, errno ${safeErrno}): ${err.message}`,
          )
          console.error(
            'Recovery note: MySQL DDL statements commit implicitly; inspect existing tables in `aminoweb` before re-running.',
          )
          process.exitCode = 1
          return
        }
      }

      await connection.query(
        'INSERT INTO schema_migrations (version, checksum_sha256) VALUES (?, ?)',
        [migration.version, migration.checksum],
      )
      console.info(`DONE ${migration.version}`)
    }
  } finally {
    await connection.end()
  }
}

await runMigrations()
