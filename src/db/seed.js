import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPool } from '../config/database.js'
import { loadSqlFiles } from './migration-lib.js'

const dbDir = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(dbDir, '../..')
const seedsDir = path.join(backendDir, 'database', 'seeds')

dotenv.config({ path: path.join(backendDir, '.env') })

const pool = createPool()

try {
  const seeds = await loadSqlFiles(seedsDir)
  for (const seed of seeds) {
    console.info(`SEED ${seed.version} (${seed.statements.length} statements)`)
    for (const sql of seed.statements) {
      await pool.query(sql)
    }
    console.info(`DONE ${seed.version}`)
  }
} finally {
  await pool.end()
}
