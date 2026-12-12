import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadSqlFiles, sha256Sql, splitSqlStatements } from '../../src/db/migration-lib.js'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const migrationsDir = path.resolve(testDir, '../../database/migrations')
const seedsDir = path.resolve(testDir, '../../database/seeds')

describe('database migration loader and SQL splitter', () => {
  it('ignores comments and splits statements without breaking semicolons in strings', () => {
    const sql = `
      -- Leading comment; should be ignored
      /* Block comment; also ignored */
      CREATE TABLE example (
        id INT PRIMARY KEY,
        note VARCHAR(50) DEFAULT 'a;b'
      );
      INSERT INTO example (id, note) VALUES (1, 'hello;world');
    `
    const stmts = splitSqlStatements(sql)
    expect(stmts).toHaveLength(2)
    expect(stmts[0]).toContain("DEFAULT 'a;b'")
    expect(stmts[1]).toContain("VALUES (1, 'hello;world')")
  })

  it('loads all 12 numbered migrations in deterministic dependency order', async () => {
    const migrations = await loadSqlFiles(migrationsDir)
    expect(migrations.map((m) => m.version)).toEqual([
      '001_auth_users_sessions.sql',
      '002_seller_profiles_documents.sql',
      '003_product_catalogue.sql',
      '004_customer_addresses_carts.sql',
      '005_orders_inventory_shipments.sql',
      '006_payments.sql',
      '007_subsidies.sql',
      '008_platform_management.sql',
      '009_seller_category_permissions.sql',
      '010_payment_exceptions.sql',
      '011_seller_fulfilment.sql',
      '012_dashboard_indexes.sql',
      '013_wishlist_and_reviews.sql',
    ])
    for (const migration of migrations) {
      expect(migration.checksum).toMatch(/^[a-f0-9]{64}$/)
      expect(migration.statements.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('computes identical normalized checksums regardless of CRLF/LF line endings', () => {
    expect(sha256Sql('SELECT 1;\r\nSELECT 2;\r\n')).toBe(sha256Sql('SELECT 1;\nSELECT 2;\n'))
  })

  it('loads the initial categories seed script cleanly', async () => {
    const seeds = await loadSqlFiles(seedsDir)
    expect(seeds.map((s) => s.version)).toEqual(['001_initial_categories.sql'])
    expect(seeds[0].statements).toHaveLength(1)
  })
})
