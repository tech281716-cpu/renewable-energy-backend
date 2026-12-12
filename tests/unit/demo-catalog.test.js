import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEMO_BRANDS, DEMO_PRODUCTS, DEMO_SELLERS } from '../../src/db/demo-catalog-data.js'
import { generateDemoProductPng } from '../../src/db/demo-image-generator.js'
import { assertDemoSeedAllowed, seedDemoCatalog } from '../../src/db/seed-demo-catalog.js'
import { createPrivateStorage, detectSafeProductImageSignature } from '../../src/services/storage/private-storage.js'

function makeFakeSeedPool({ failAfterImages = null, preExistingUserEmail = null } = {}) {
  const executed = []
  let nextId = 100
  let imageInserts = 0
  let rolledBack = false
  let committed = false

  const conn = {
    beginTransaction: vi.fn(async () => {}),
    commit: vi.fn(async () => {
      committed = true
    }),
    rollback: vi.fn(async () => {
      rolledBack = true
    }),
    release: vi.fn(() => {}),
    query: vi.fn(async (sql, params = []) => {
      const n = sql.replace(/\s+/g, ' ').trim()
      executed.push(n)
      if (n.includes("FROM users WHERE role = 'admin'")) return [[{ id: 1 }]]
      if (n.includes('FROM categories WHERE active = 1')) {
        return [[
          { id: 1, slug: 'solar-panels' },
          { id: 2, slug: 'inverters' },
          { id: 3, slug: 'batteries' },
          { id: 4, slug: 'accessories' },
        ]]
      }
      if (n.includes('FROM brands WHERE slug = ?')) return [[{ id: nextId++ }]]
      if (n.includes('FROM users WHERE email = ?')) {
        return [preExistingUserEmail && params[0] === preExistingUserEmail ? [{ id: 55 }] : []]
      }
      if (n.includes('FROM seller_profiles WHERE user_id = ?')) return [[]]
      if (n.includes('FROM products WHERE slug = ?')) return [[]]
      if (n.includes('FROM product_images WHERE product_id = ?')) return [[]]
      return [[]]
    }),
    execute: vi.fn(async (sql) => {
      const n = sql.replace(/\s+/g, ' ').trim()
      executed.push(n)
      if (n.startsWith('INSERT INTO seller_profiles')) {
        if (/\bcity\b|\bpincode\b/i.test(n)) {
          throw new Error("ER_BAD_FIELD_ERROR: Unknown column 'city' in 'field list'")
        }
      }
      if (n.startsWith('INSERT INTO product_images')) {
        imageInserts += 1
        if (failAfterImages !== null && imageInserts >= failAfterImages) {
          throw new Error('Simulated DB error during product_images insert')
        }
      }
      return [{ insertId: nextId++, affectedRows: 1 }]
    }),
  }

  return {
    pool: { getConnection: vi.fn(async () => conn) },
    conn,
    executed,
    getState: () => ({ committed, rolledBack }),
  }
}

describe('Demo product catalogue dataset, PNG generator, and seed script', () => {
  it('defines at least 30 unique products with exact 10/8/7/5 category distribution', () => {
    expect(DEMO_PRODUCTS.length).toBeGreaterThanOrEqual(30)

    const counts = DEMO_PRODUCTS.reduce((acc, p) => {
      acc[p.categorySlug] = (acc[p.categorySlug] || 0) + 1
      return acc
    }, {})

    expect(counts).toEqual({
      'solar-panels': 10,
      inverters: 8,
      batteries: 7,
      accessories: 5,
    })

    const skus = new Set(DEMO_PRODUCTS.map((p) => p.sku))
    const slugs = new Set(DEMO_PRODUCTS.map((p) => p.slug))
    expect(skus.size).toBe(DEMO_PRODUCTS.length)
    expect(slugs.size).toBe(DEMO_PRODUCTS.length)

    const sellerKeys = new Set(DEMO_SELLERS.map((s) => s.key))
    const brandSlugs = new Set(DEMO_BRANDS.map((b) => b.slug))
    for (const p of DEMO_PRODUCTS) {
      expect(sellerKeys.has(p.sellerKey)).toBe(true)
      expect(brandSlugs.has(p.brandSlug)).toBe(true)
      expect(Number.isSafeInteger(p.pricePaise) && p.pricePaise > 0).toBe(true)
      expect(p.stockOnHand).toBeGreaterThan(0)
      expect(p.specs.length).toBeGreaterThanOrEqual(3)
    }
  })

  it('generates distinct valid PNG images accepted by private-storage image validator', () => {
    const hashes = new Set()
    for (let i = 0; i < DEMO_PRODUCTS.length; i += 1) {
      const buf = generateDemoProductPng({ categorySlug: DEMO_PRODUCTS[i].categorySlug, variantIndex: i })
      const meta = detectSafeProductImageSignature(buf)
      expect(meta).toEqual({ mimeType: 'image/png', ext: 'png', width: 480, height: 360 })
      hashes.add(buf.toString('base64').slice(0, 120) + buf.length)
    }
    expect(hashes.size).toBe(DEMO_PRODUCTS.length)
  })

  it('enforces safety guards against production or missing ALLOW_DEMO_SEED', () => {
    expect(() => assertDemoSeedAllowed({ NODE_ENV: 'production', ALLOW_DEMO_SEED: 'true' })).toThrow(/production/i)
    expect(() => assertDemoSeedAllowed({ NODE_ENV: 'development' })).toThrow(/ALLOW_DEMO_SEED/i)
    expect(() => assertDemoSeedAllowed({ NODE_ENV: 'development', ALLOW_DEMO_SEED: 'true', DB_HOST: 'prod.db.internal' })).toThrow(/not local/i)
  })

  it('uses valid 001-009 seller_profiles columns (no city/pincode) and recovers idempotently', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-demo-seed-ok-'))
    try {
      const storage = createPrivateStorage({ rootDir: tempRoot })
      const { pool, executed, getState } = makeFakeSeedPool({
        preExistingUserEmail: 'demo-seller-solaris@aminoweb.local',
      })

      const summary = await seedDemoCatalog({
        pool,
        storage,
        env: { NODE_ENV: 'development', ALLOW_DEMO_SEED: 'true', DB_HOST: '127.0.0.1' },
      })

      expect(getState().committed).toBe(true)
      expect(getState().rolledBack).toBe(false)
      expect(summary).toEqual({
        sellers: 3,
        brands: 8,
        totalProductsDefined: 30,
        productsCreated: 30,
        productsPreserved: 0,
        imagesCreated: 30,
      })

      const spInserts = executed.filter((sql) => sql.startsWith('INSERT INTO seller_profiles'))
      expect(spInserts).toHaveLength(3)
      for (const sql of spInserts) {
        expect(sql).not.toMatch(/\bcity\b|\bpincode\b/i)
      }
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('rolls back transaction and cleans up orphan PNG files on failure', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'aminoweb-demo-seed-fail-'))
    try {
      const storage = createPrivateStorage({ rootDir: tempRoot })
      const { pool, getState } = makeFakeSeedPool({ failAfterImages: 3 })

      await expect(
        seedDemoCatalog({
          pool,
          storage,
          env: { NODE_ENV: 'development', ALLOW_DEMO_SEED: 'true', DB_HOST: '127.0.0.1' },
        }),
      ).rejects.toThrow(/Simulated DB error/)

      expect(getState().committed).toBe(false)
      expect(getState().rolledBack).toBe(true)

      const productsDir = path.join(tempRoot, 'controlled-public', 'products')
      const subdirs = await fs.readdir(productsDir)
      for (const sub of subdirs) {
        const files = await fs.readdir(path.join(productsDir, sub))
        expect(files).toHaveLength(0)
      }
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true })
    }
  })
})
