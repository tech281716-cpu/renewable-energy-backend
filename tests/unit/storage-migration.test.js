import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { migrateStorage } from '../../src/db/migrate-storage.js'
import { createSellerService } from '../../src/modules/seller/seller.service.js'
import { createAdminService } from '../../src/modules/admin/admin.service.js'
import { decryptBuffer, isEncryptedEnvelope } from '../../src/services/storage/kyc-crypto.js'
import { createPrivateStorage } from '../../src/services/storage/private-storage.js'

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n')
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0xf3, 0xff, 0x61,
])

describe('storage migration & KYC document access audit logging', () => {
  const tempBase = path.join(os.tmpdir(), `aminoweb-stor-mig-${Date.now()}`)
  const srcRoot = path.join(tempBase, 'src')
  const dstRoot = path.join(tempBase, 'dst')
  const key = crypto.randomBytes(32).toString('hex')

  afterAll(async () => {
    await fs.rm(tempBase, { recursive: true, force: true })
  })

  it('migrates product images and encrypts legacy plaintext KYC files while preserving originals', async () => {
    const imgKey = 'products/10/demo.png'
    const kycKey = 'kyc/5/doc.pdf'
    await fs.mkdir(path.join(srcRoot, 'products', '10'), { recursive: true })
    await fs.mkdir(path.join(srcRoot, 'kyc', '5'), { recursive: true })
    await fs.writeFile(path.join(srcRoot, imgKey), VALID_PNG)
    await fs.writeFile(path.join(srcRoot, kycKey), VALID_PDF)
    await fs.writeFile(path.join(srcRoot, 'orphan.bin'), Buffer.from('orphan'))

    const pool = {
      query: vi.fn(async (sql) => {
        if (sql.includes('FROM product_images')) return [[{ id: 1, objectKey: imgKey }, { id: 2, objectKey: 'products/99/missing.png' }]]
        if (sql.includes('FROM seller_documents')) return [[{ id: 10, objectKey: kycKey }]]
        return [[]]
      }),
    }

    const dry = await migrateStorage({ pool, sourceRoot: srcRoot, targetRoot: dstRoot, encryptionKey: key, execute: false })
    expect(dry.mode).toBe('dry_run')
    expect(dry.missingInSourceCount).toBe(1)
    expect(dry.orphanedOnDiskCount).toBe(1)

    const exec = await migrateStorage({ pool, sourceRoot: srcRoot, targetRoot: dstRoot, encryptionKey: key, execute: true })
    expect(exec.productImagesMigrated).toBe(1)
    expect(exec.kycDocsMigrated).toBe(1)

    // Original source files preserved
    expect((await fs.readFile(path.join(srcRoot, kycKey))).equals(VALID_PDF)).toBe(true)

    // Destination KYC file is encrypted and decrypts back to VALID_PDF
    const dstKyc = await fs.readFile(path.join(dstRoot, kycKey))
    expect(isEncryptedEnvelope(dstKyc)).toBe(true)
    expect(decryptBuffer(dstKyc, key, { aad: kycKey }).equals(VALID_PDF)).toBe(true)
  })

  it('records audit_logs on seller and admin KYC document views and denied seller access', async () => {
    const storage = createPrivateStorage({
      rootDir: path.join(tempBase, 'audit-store'),
      env: { NODE_ENV: 'production', STORAGE_ROOT_DIR: path.join(tempBase, 'audit-store'), KYC_ENCRYPTION_KEY: key },
    })
    const saved = await storage.saveByPurpose({ purpose: 'seller_kyc', entityId: 5, buffer: VALID_PDF })

    const auditInserts = []
    const pool = {
      query: vi.fn(async (sql, params) => {
        if (sql.includes('INSERT INTO audit_logs')) {
          auditInserts.push(params)
          return [{ insertId: auditInserts.length }]
        }
        if (sql.includes('FROM seller_profiles')) return [[{ id: 5, userId: 50, kycStatus: 'submitted', userStatus: 'active' }]]
        if (sql.includes('FROM seller_documents') && params.includes(999)) return [[]]
        if (sql.includes('FROM seller_documents')) {
          return [[{ id: 10, sellerId: 5, docType: 'pan_card', objectKey: saved.objectKey, mimeType: 'application/pdf' }]]
        }
        return [[]]
      }),
      execute: vi.fn(async (sql, params) => {
        if (sql.includes('INSERT INTO audit_logs')) auditInserts.push(params)
        return [{ insertId: auditInserts.length }]
      }),
    }

    const sellerSvc = createSellerService(pool, { storage })
    const adminSvc = createAdminService(pool, { storage })

    const sDoc = await sellerSvc.getDocumentContent(50, 10, { ipAddress: '127.0.0.1', userAgent: 'vitest' })
    expect(sDoc.buffer.equals(VALID_PDF)).toBe(true)
    await expect(sellerSvc.getDocumentContent(50, 999, { ipAddress: '127.0.0.1' })).rejects.toThrow(/Document not found/i)

    const aDoc = await adminSvc.getSellerDocumentContent(1, 5, 10, { ipAddress: '127.0.0.1', userAgent: 'vitest' })
    expect(aDoc.buffer.equals(VALID_PDF)).toBe(true)

    const actions = auditInserts.map((p) => p[1])
    expect(actions).toContain('seller.kyc_document_viewed')
    expect(actions).toContain('seller.kyc_document_access_denied')
    expect(actions).toContain('admin.kyc_document_viewed')
  })
})
