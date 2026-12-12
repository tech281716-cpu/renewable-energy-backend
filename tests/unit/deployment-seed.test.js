import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runDeploymentSeedIfEnabled } from '../../src/db/deployment-seed.js'
import { createPrivateStorage } from '../../src/services/storage/private-storage.js'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
])

describe('Automatic deployment seeding (deployment-seed.js)', () => {
  const tempDirs = []
  const quietLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

  afterEach(async () => {
    vi.clearAllMocks()
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  async function makeFixtureEnv() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-deploy-seed-'))
    tempDirs.push(root)
    const seedDir = path.join(root, 'seed')
    const storageDir = path.join(root, 'storage')
    const objectKey = 'products/101/panel.png'
    const assetPath = path.join(seedDir, 'assets', objectKey)
    await fs.mkdir(path.dirname(assetPath), { recursive: true })
    await fs.writeFile(assetPath, VALID_PNG)
    const sha256 = crypto.createHash('sha256').update(VALID_PNG).digest('hex')

    const dataset = {
      version: 'local-v1',
      exportedAt: '2026-12-12T00:00:00.000Z',
      sourceDatabase: 'aminoweb',
      counts: { products: 1, productImages: 1, assets: 1 },
      assets: [{ imageId: 1, productId: 101, objectKey, sha256, sizeBytes: VALID_PNG.length }],
      data: {
        categories: [{ id: 1, name: 'Solar Panels', slug: 'solar-panels', sortOrder: 1, active: true }],
        brands: [{ id: 1, name: 'SunCore', slug: 'suncore', active: true }],
        users: [{ id: 10, email: 'demo-seller@aminoweb.local', fullName: 'Demo Seller', role: 'seller', status: 'active' }],
        sellerProfiles: [{ id: 20, userId: 10, storeName: 'Demo Store', storeSlug: 'demo-store', businessName: 'Demo Pvt Ltd', stateCode: 'MH', kycStatus: 'approved' }],
        sellerCategories: [{ sellerId: 20, categoryId: 1 }],
        products: [{ id: 101, sellerId: 20, categoryId: 1, brandId: 1, title: 'Demo 550W Panel', slug: 'demo-550w-panel', sku: 'DEMO-550', description: 'Panel', pricePaise: 1500000, stockOnHand: 10, status: 'approved' }],
        productSpecifications: [{ productId: 101, specKey: 'Cell Type', specValue: 'Mono PERC', sortOrder: 1 }],
        productImages: [{ id: 1, productId: 101, objectKey, altText: 'Panel', sortOrder: 1 }],
      },
    }
    await fs.writeFile(path.join(seedDir, 'dataset.json'), JSON.stringify(dataset), 'utf8')
    const storage = createPrivateStorage({ rootDir: storageDir })
    return { seedDir, storageDir, storage, objectKey }
  }

  function makeMockPool() {
    let seedState = null
    const queries = []
    const conn = {
      async query(sql, params = []) {
        const q = String(sql)
        queries.push(q)
        if (q.includes('GET_LOCK')) return [[{ acquired: 1 }]]
        if (q.includes('RELEASE_LOCK')) return [[{ released: 1 }]]
        if (q.includes("setting_key = 'deployment_seed_state'")) {
          return [seedState ? [{ val: seedState }] : []]
        }
        if (q.includes('INSERT INTO settings')) {
          seedState = params[0]
          if (q.includes("WHERE role = 'admin'")) {
          return [[{ id: 1 }]]
        }
        if (q.includes('FROM seller_categories WHERE seller_id = ? AND category_id = ?')) {
          return [[]]
        }
        if (q.includes('SELECT COUNT(*) AS cnt FROM seller_categories')) {
          return [[{ cnt: 1 }]]
        }
        if (q.includes('SELECT COUNT(*) AS cnt FROM products')) {
          return [[{ cnt: Array.isArray(params[0]) ? params[0].length : 1 }]]
        }
        return [{ affectedRows: 1 }]
        }
        if (q.includes("WHERE role = 'admin'")) {
          return [[{ id: 1 }]]
        }
        if (q.includes('FROM seller_categories WHERE seller_id = ? AND category_id = ?')) {
          return [[]]
        }
        if (q.includes('SELECT COUNT(*) AS cnt FROM seller_categories')) {
          return [[{ cnt: 1 }]]
        }
        if (q.includes('SELECT COUNT(*) AS cnt FROM products')) {
          return [[{ cnt: Array.isArray(params[0]) ? params[0].length : 1 }]]
        }
        return [{ affectedRows: 1 }]
      },
      async beginTransaction() {},
      async commit() {},
      async rollback() {},
      release() {},
    }
    return {
      queries,
      pool: {
        async getConnection() {
          return conn
        },
      },
    }
  }

  it('skips when AUTO_DEPLOYMENT_SEED is false', async () => {
    const { seedDir, storage } = await makeFixtureEnv()
    const { pool } = makeMockPool()
    const res = await runDeploymentSeedIfEnabled({
      pool,
      storage,
      seedDir,
      env: { AUTO_DEPLOYMENT_SEED: 'false' },
      logger: quietLogger,
    })
    expect(res).toEqual({ executed: false, reason: 'disabled' })
  })

  it('refuses when DEPLOYMENT_SEED_ENV_CONFIRMED is not isolated_demo', async () => {
    const { seedDir, storage } = await makeFixtureEnv()
    const { pool } = makeMockPool()
    await expect(
      runDeploymentSeedIfEnabled({
        pool,
        storage,
        seedDir,
        env: { AUTO_DEPLOYMENT_SEED: 'true', DEPLOYMENT_SEED_ENV_CONFIRMED: 'production' },
        logger: quietLogger,
      }),
    ).rejects.toThrow(/isolated_demo/)
  })

  it('applies dataset and assets on first run and skips idempotently on second run', async () => {
    const { seedDir, storage, objectKey } = await makeFixtureEnv()
    const { pool } = makeMockPool()
    const env = {
      AUTO_DEPLOYMENT_SEED: 'true',
      DEPLOYMENT_SEED_ENV_CONFIRMED: 'isolated_demo',
      DEPLOYMENT_SEED_VERSION: 'local-v1',
    }

    const first = await runDeploymentSeedIfEnabled({ pool, storage, seedDir, env, logger: quietLogger })
    expect(first.executed).toBe(true)
    expect(first.assetsCopied).toBe(1)

    const storedBuf = await storage.readDocument(objectKey)
    expect(storedBuf.equals(VALID_PNG)).toBe(true)

    const second = await runDeploymentSeedIfEnabled({ pool, storage, seedDir, env, logger: quietLogger })
    expect(second).toEqual({ executed: false, reason: 'already_applied', version: 'local-v1' })
  })

  it('supports dry_run mode without mutating storage or DB', async () => {
    const { seedDir, storage } = await makeFixtureEnv()
    const { pool } = makeMockPool()
    const res = await runDeploymentSeedIfEnabled({
      pool,
      storage,
      seedDir,
      env: {
        AUTO_DEPLOYMENT_SEED: 'true',
        DEPLOYMENT_SEED_ENV_CONFIRMED: 'isolated_demo',
        DEPLOYMENT_SEED_VERSION: 'local-v1',
        DEPLOYMENT_SEED_MODE: 'dry_run',
      },
      logger: quietLogger,
    })
    expect(res.executed).toBe(false)
    expect(res.mode).toBe('dry_run')
    expect(res.datasetCounts.products).toBe(1)
  })

  it('skips when MySQL returns deployment_seed_state as an already-parsed object', async () => {
    const { seedDir, storage } = await makeFixtureEnv()
    const pool = {
      async getConnection() {
        return {
          async query(sql) {
            if (String(sql).includes('GET_LOCK')) return [[{ acquired: 1 }]]
            if (String(sql).includes('RELEASE_LOCK')) return [[{ released: 1 }]]
            if (String(sql).includes("setting_key = 'deployment_seed_state'")) {
              return [[{ val: { version: 'local-v1', appliedAt: '2026-12-12T00:00:00.000Z' } }]]
            }
            return [[]]
          },
          async rollback() {},
          release() {},
        }
      },
    }
    const res = await runDeploymentSeedIfEnabled({
      pool,
      storage,
      seedDir,
      env: { AUTO_DEPLOYMENT_SEED: 'true', DEPLOYMENT_SEED_ENV_CONFIRMED: 'isolated_demo', DEPLOYMENT_SEED_VERSION: 'local-v1' },
      logger: quietLogger,
    })
    expect(res).toEqual({ executed: false, reason: 'already_applied', version: 'local-v1' })
  })

  it('throws on corrupt deployment_seed_state instead of treating as fresh', async () => {
    const { seedDir, storage } = await makeFixtureEnv()
    const pool = {
      async getConnection() {
        return {
          async query(sql) {
            if (String(sql).includes('GET_LOCK')) return [[{ acquired: 1 }]]
            if (String(sql).includes('RELEASE_LOCK')) return [[{ released: 1 }]]
            if (String(sql).includes("setting_key = 'deployment_seed_state'")) {
              return [[{ val: '{bad-json' }]]
            }
            return [[]]
          },
          async rollback() {},
          release() {},
        }
      },
    }
    await expect(
      runDeploymentSeedIfEnabled({
        pool,
        storage,
        seedDir,
        env: { AUTO_DEPLOYMENT_SEED: 'true', DEPLOYMENT_SEED_ENV_CONFIRMED: 'isolated_demo', DEPLOYMENT_SEED_VERSION: 'local-v1' },
        logger: quietLogger,
      }),
    ).rejects.toThrow(/Corrupt deployment_seed_state/)
  })
})
