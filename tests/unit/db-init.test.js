import { describe, expect, it, vi } from 'vitest'
import { runSystemInitialization } from '../../src/db/init-db.js'
import { assertDemoSeedAllowed } from '../../src/db/seed-demo-catalog.js'
import { loadSqlFiles } from '../../src/db/migration-lib.js'

describe('permanent database initialization & demo guards', () => {
  it('aborts cleanly when concurrent initialization lock is held', async () => {
    const conn = {
      query: vi
        .fn()
        .mockResolvedValueOnce([[{ db: 'aminoweb_test', cu: 'aminoweb_test_migrator@127.0.0.1' }]])
        .mockResolvedValueOnce([[{ acquired: 0 }]]),
      release: vi.fn(),
    }
    const migrationPool = { getConnection: vi.fn(async () => conn) }

    await expect(runSystemInitialization({ migrationPool })).rejects.toThrow(/already running/i)
    expect(conn.release).toHaveBeenCalledTimes(1)
  })

  it('skips already-applied migrations with matching checksums and runs idempotent system seeds', async () => {
    const migrations = await loadSqlFiles('database/migrations')
    const conn = {
      query: vi.fn(async (sql) => {
        if (sql.includes('SELECT DATABASE()')) return [[{ db: 'aminoweb_test', cu: 'migrator@127.0.0.1' }]]
        if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]]
        if (sql.includes('SELECT version, checksum_sha256')) {
          return [migrations.map((m) => ({ version: m.version, checksum_sha256: m.checksum }))]
        }
        return [[]]
      }),
      execute: vi.fn(async () => [{}]),
      release: vi.fn(),
    }
    const migrationPool = { getConnection: vi.fn(async () => conn) }

    const summary = await runSystemInitialization({ migrationPool, logger: { info: () => {} } })
    expect(summary.migrationsApplied).toBe(0)
    expect(summary.migrationsSkipped).toBe(migrations.length)
    expect(summary.systemSeedsApplied).toBeGreaterThanOrEqual(1)
    expect(conn.query).toHaveBeenCalledWith('SELECT RELEASE_LOCK(?)', ['aminoweb_db_init_lock'])
  })

  it('stops safely on partial migration 011 error 1419 and releases initialization lock', async () => {
    const conn = {
      query: vi.fn(async (sql) => {
        if (sql.includes('SELECT DATABASE()')) return [[{ db: 'aminoweb_test', cu: 'migrator@127.0.0.1' }]]
        if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]]
        if (sql.includes('SELECT version, checksum_sha256')) return [[]]
        if (sql.includes('CREATE TRIGGER')) {
          const err = new Error('Trigger requires SUPER')
          err.errno = 1419
          throw err
        }
        return [[]]
      }),
      execute: vi.fn(async () => [{}]),
      release: vi.fn(),
    }
    const migrationPool = { getConnection: vi.fn(async () => conn) }

    await expect(runSystemInitialization({ migrationPool, logger: { info: () => {} } })).rejects.toThrow(/1419/)
    expect(conn.query).toHaveBeenCalledWith('SELECT RELEASE_LOCK(?)', ['aminoweb_db_init_lock'])
    expect(conn.release).toHaveBeenCalledTimes(1)
  })

  it('rejects checksum mismatches on already-applied migrations', async () => {
    const migrations = await loadSqlFiles('database/migrations')
    const conn = {
      query: vi.fn(async (sql) => {
        if (sql.includes('SELECT DATABASE()')) return [[{ db: 'aminoweb_test', cu: 'migrator@127.0.0.1' }]]
        if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]]
        if (sql.includes('SELECT version, checksum_sha256')) {
          return [[{ version: migrations[0].version, checksum_sha256: '0'.repeat(64) }]]
        }
        return [[]]
      }),
      release: vi.fn(),
    }
    const migrationPool = { getConnection: vi.fn(async () => conn) }

    await expect(runSystemInitialization({ migrationPool })).rejects.toThrow(/Checksum mismatch/i)
  })

  it('enforces demo provisioning safety guards for production and remote targets', () => {
    expect(() => assertDemoSeedAllowed({ NODE_ENV: 'production', ALLOW_DEMO_SEED: 'true' })).toThrow(/production/i)
    expect(() =>
      assertDemoSeedAllowed({
        NODE_ENV: 'development',
        RAILWAY_ENVIRONMENT_NAME: 'production',
        ALLOW_DEMO_SEED: 'true',
      }),
    ).toThrow(/production/i)
    expect(() => assertDemoSeedAllowed({ NODE_ENV: 'development' })).toThrow(/ALLOW_DEMO_SEED/i)
    expect(() =>
      assertDemoSeedAllowed({ NODE_ENV: 'development', ALLOW_DEMO_SEED: 'true', DB_HOST: 'db.example.com' }),
    ).toThrow(/ALLOW_REMOTE_DEMO_SEED/i)
    expect(() =>
      assertDemoSeedAllowed({
        NODE_ENV: 'development',
        ALLOW_DEMO_SEED: 'true',
        ALLOW_REMOTE_DEMO_SEED: 'true',
        DB_HOST: 'db.example.com',
        DB_NAME: 'aminoweb_staging',
        DEMO_TARGET_DB: 'aminoweb_staging',
      }),
    ).toThrow(/DEMO_ENV_CONFIRMED/i)
    expect(() =>
      assertDemoSeedAllowed({
        NODE_ENV: 'development',
        ALLOW_DEMO_SEED: 'true',
        ALLOW_REMOTE_DEMO_SEED: 'true',
        DEMO_ENV_CONFIRMED: 'isolated_demo',
        DB_HOST: 'db.example.com',
        DB_NAME: 'aminoweb_staging',
        DEMO_TARGET_DB: 'wrong_db',
      }),
    ).toThrow(/DEMO_TARGET_DB/i)
    expect(() =>
      assertDemoSeedAllowed({
        NODE_ENV: 'development',
        ALLOW_DEMO_SEED: 'true',
        ALLOW_REMOTE_DEMO_SEED: 'true',
        DEMO_ENV_CONFIRMED: 'isolated_demo',
        DB_HOST: 'db.example.com',
        DB_NAME: 'aminoweb_staging',
        DEMO_TARGET_DB: 'aminoweb_staging',
      }),
    ).not.toThrow()
  })
})
