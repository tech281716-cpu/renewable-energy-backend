import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createPrivateStorage } from '../../src/services/storage/private-storage.js'
import { STORAGE_CLASSIFICATIONS, getStoragePolicy } from '../../src/services/storage/storage-policies.js'
import { decryptBuffer, isEncryptedEnvelope } from '../../src/services/storage/kyc-crypto.js'

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n')
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0xf3, 0xff, 0x61,
])

describe('centralized storage, policy registry, and AES-256-GCM KYC encryption', () => {
  const tempRoot = path.join(os.tmpdir(), `aminoweb-storage-sec-${Date.now()}`)
  const testKey = crypto.randomBytes(32).toString('hex')
  const wrongKey = crypto.randomBytes(32).toString('hex')

  afterAll(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true })
  })

  it('classifies public, controlled-public, and private policies and rejects unknown policies', () => {
    expect(getStoragePolicy('public_banner').classification).toBe(STORAGE_CLASSIFICATIONS.PUBLIC)
    expect(getStoragePolicy('product_image').classification).toBe(STORAGE_CLASSIFICATIONS.CONTROLLED_PUBLIC)
    expect(getStoragePolicy('seller_kyc').classification).toBe(STORAGE_CLASSIFICATIONS.PRIVATE)
    expect(getStoragePolicy('seller_kyc').encrypt).toBe(true)
    expect(getStoragePolicy('seller_kyc').auditRead).toBe(true)
    expect(() => getStoragePolicy('arbitrary_client_path')).toThrow(/unknown storage policy/i)
  })

  it('encrypts KYC documents with unique random nonces and fails safely on wrong keys or tampering', async () => {
    const storage = createPrivateStorage({
      rootDir: tempRoot,
      env: { NODE_ENV: 'production', STORAGE_ROOT_DIR: tempRoot, KYC_ENCRYPTION_KEY: testKey },
    })

    const saved1 = await storage.saveByPurpose({ purpose: 'seller_kyc', entityId: 42, buffer: VALID_PDF })
    const saved2 = await storage.saveByPurpose({ purpose: 'seller_kyc', entityId: 42, buffer: VALID_PDF })
    expect(saved1.classification).toBe(STORAGE_CLASSIFICATIONS.PRIVATE)
    expect(saved1.encrypted).toBe(true)
    expect(saved1.objectKey).toMatch(/^private\/kyc\/42\/[0-9a-f-]+\.pdf$/)

    const disk1 = await fs.readFile(path.join(tempRoot, saved1.objectKey))
    const disk2 = await fs.readFile(path.join(tempRoot, saved2.objectKey))
    expect(isEncryptedEnvelope(disk1)).toBe(true)
    expect(disk1.equals(disk2)).toBe(false) // unique random IV per file
    expect(disk1.includes(VALID_PDF)).toBe(false) // plaintext never stored on disk

    const readOk = await storage.readByPurpose({ purpose: 'seller_kyc', objectKey: saved1.objectKey })
    expect(readOk.buffer.equals(VALID_PDF)).toBe(true)

    // Wrong key fails closed
    expect(() => decryptBuffer(disk1, wrongKey, { aad: saved1.objectKey })).toThrow(/tampered|invalid key/i)

    // Tampered ciphertext fails closed
    const tampered = Buffer.from(disk1)
    tampered[tampered.length - 1] ^= 0xff
    expect(() => decryptBuffer(tampered, testKey, { aad: saved1.objectKey })).toThrow(/tampered|invalid key/i)

    // Missing key fails closed in non-test environments
    const unconfigured = createPrivateStorage({ rootDir: tempRoot, env: { NODE_ENV: 'production', STORAGE_ROOT_DIR: tempRoot } })
    await expect(unconfigured.saveByPurpose({ purpose: 'seller_kyc', entityId: 42, buffer: VALID_PDF })).rejects.toThrow(/KYC_ENCRYPTION_KEY/i)
  })

  it('blocks path traversal, enforces strict legacy plaintext policy, and quarantines suspicious uploads', async () => {
    const storage = createPrivateStorage({
      rootDir: tempRoot,
      env: {
        NODE_ENV: 'test',
        STORAGE_ROOT_DIR: tempRoot,
        KYC_ENCRYPTION_KEY: testKey,
        ALLOW_LEGACY_PLAINTEXT_KYC: 'false',
      },
    })

    await expect(storage.readDocument('../outside.pdf')).rejects.toThrow(/Invalid storage key/i)
    await expect(storage.readDocument('kyc/1/../../secret.pdf')).rejects.toThrow(/Invalid storage key/i)
    await expect(storage.readDocument('kyc/1/bad\0.pdf')).rejects.toThrow(/Invalid storage key/i)

    // Unencrypted legacy KYC blocked when ALLOW_LEGACY_PLAINTEXT_KYC=false
    const legacyKey = 'kyc/99/legacy-plain.pdf'
    await fs.mkdir(path.join(tempRoot, 'kyc', '99'), { recursive: true })
    await fs.writeFile(path.join(tempRoot, legacyKey), VALID_PDF)
    await expect(storage.readByPurpose({ purpose: 'seller_kyc', objectKey: legacyKey })).rejects.toThrow(/strict encryption policy/i)

    // Product image compatibility (unencrypted controlled_public)
    const imgRes = await storage.saveByPurpose({ purpose: 'product_image', entityId: 7, buffer: VALID_PNG })
    expect(imgRes.objectKey).toMatch(/^controlled-public\/products\/7\/[0-9a-f-]+\.png$/)
    expect(imgRes.encrypted).toBe(false)
    const imgRead = await storage.readByPurpose({ purpose: 'product_image', objectKey: imgRes.objectKey })
    expect(imgRead.buffer.equals(VALID_PNG)).toBe(true)

    // Quarantine + physical directory separation check
    await storage.assertReady()
    const qRes = await storage.quarantineBuffer({ reason: 'bad_magic', buffer: Buffer.from('malware-test') })
    expect(qRes.classification).toBe(STORAGE_CLASSIFICATIONS.QUARANTINE)
    expect(qRes.objectKey).toMatch(/^quarantine\/bad_magic-/)
  })

  it('fails safely on startup in production when persistent storage or Railway volume mount is unconfigured', async () => {
    const prodStorage = createPrivateStorage({ env: { NODE_ENV: 'production' } })
    await expect(prodStorage.assertReady({ requireConfiguredInProduction: true })).rejects.toThrow(/STORAGE_ROOT_DIR/i)

    const missingMount = createPrivateStorage({
      rootDir: tempRoot,
      env: { NODE_ENV: 'production', RAILWAY_ENVIRONMENT: 'production', STORAGE_ROOT_DIR: tempRoot },
    })
    await expect(missingMount.assertReady({ requireConfiguredInProduction: true })).rejects.toThrow(/RAILWAY_VOLUME_MOUNT_PATH/i)

    const outsideMount = createPrivateStorage({
      rootDir: tempRoot,
      env: {
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT: 'production',
        STORAGE_ROOT_DIR: tempRoot,
        RAILWAY_VOLUME_MOUNT_PATH: path.join(os.tmpdir(), 'different-mount'),
      },
    })
    await expect(outsideMount.assertReady({ requireConfiguredInProduction: true })).rejects.toThrow(/inside RAILWAY_VOLUME_MOUNT_PATH/i)

    const validMount = createPrivateStorage({
      rootDir: tempRoot,
      env: {
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT: 'production',
        STORAGE_ROOT_DIR: tempRoot,
        RAILWAY_VOLUME_MOUNT_PATH: tempRoot,
      },
    })
    const res = await validMount.assertReady({ requireConfiguredInProduction: true })
    expect(res.writable).toBe(true)
    expect(res.railwayVolumeVerified).toBe(true)
  })
})
