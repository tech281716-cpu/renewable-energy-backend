import dotenv from 'dotenv'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPool } from '../config/database.js'
import { decryptBuffer, encryptBuffer, isEncryptedEnvelope, parseEncryptionKey } from '../services/storage/kyc-crypto.js'

const dbDir = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(dbDir, '../..')
const defaultSourceRoot = path.join(backendDir, 'private-uploads')

dotenv.config({ path: path.join(backendDir, '.env') })

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

async function listFilesRecursive(dirPath, baseDir = dirPath) {
  let entries
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true })
  } catch (err) {
    if (err?.code === 'ENOENT') return []
    throw err
  }
  const files = []
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(full, baseDir)))
    } else if (entry.isFile()) {
      files.push(path.relative(baseDir, full).replace(/\\/g, '/'))
    }
  }
  return files
}

function resolveContained(rootDir, objectKey) {
  if (typeof objectKey !== 'string' || objectKey.includes('\0') || objectKey.includes('..') || path.isAbsolute(objectKey)) {
    throw new Error(`Unsafe object key: ${objectKey}`)
  }
  const target = path.resolve(rootDir, objectKey)
  if (!target.startsWith(rootDir + path.sep)) {
    throw new Error(`Path traversal blocked: ${objectKey}`)
  }
  return target
}

export async function migrateStorage({
  pool,
  sourceRoot = process.env.SOURCE_STORAGE_DIR || process.env.PRIVATE_STORAGE_DIR || defaultSourceRoot,
  targetRoot = process.env.TARGET_STORAGE_DIR || process.env.STORAGE_ROOT_DIR,
  encryptionKey = process.env.KYC_ENCRYPTION_KEY,
  execute = false,
} = {}) {
  const resolvedSource = path.resolve(sourceRoot)
  const resolvedTarget = targetRoot ? path.resolve(targetRoot) : resolvedSource

  if (execute && !targetRoot) {
    throw new Error('TARGET_STORAGE_DIR (or STORAGE_ROOT_DIR) must be set when running --execute.')
  }
  const parsedKey = execute ? parseEncryptionKey(encryptionKey) : null

  const [productImages] = await pool.query('SELECT id, object_key AS objectKey FROM product_images ORDER BY id ASC')
  const [kycDocs] = await pool.query('SELECT id, object_key AS objectKey FROM seller_documents ORDER BY id ASC')

  const referencedKeys = new Set([
    ...productImages.map((r) => r.objectKey),
    ...kycDocs.map((r) => r.objectKey),
  ])

  const diskFiles = await listFilesRecursive(resolvedSource)
  const orphanedOnDisk = diskFiles.filter((rel) => !referencedKeys.has(rel))
  const missingInSource = []
  let productImagesMigrated = 0
  let productImagesVerifiedExisting = 0
  let kycDocsMigrated = 0
  let kycDocsVerifiedExisting = 0

  for (const img of productImages) {
    const srcPath = resolveContained(resolvedSource, img.objectKey)
    let srcBuf
    try {
      srcBuf = await fs.readFile(srcPath)
    } catch (err) {
      if (err?.code === 'ENOENT') {
        missingInSource.push({ type: 'product_image', id: img.id })
        continue
      }
      throw err
    }

    if (!execute) continue

    const dstPath = resolveContained(resolvedTarget, img.objectKey)
    const srcHash = sha256(srcBuf)
    let dstExists = false
    try {
      const existingDst = await fs.readFile(dstPath)
      dstExists = true
      if (sha256(existingDst) !== srcHash) {
        throw new Error(`Destination integrity mismatch for product_image id=${img.id}; refusing to overwrite.`)
      }
      productImagesVerifiedExisting += 1
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }

    if (!dstExists) {
      await fs.mkdir(path.dirname(dstPath), { recursive: true })
      await fs.writeFile(dstPath, srcBuf, { flag: 'wx' })
      const verified = await fs.readFile(dstPath)
      if (sha256(verified) !== srcHash) {
        throw new Error(`Post-copy SHA-256 verification failed for product_image id=${img.id}`)
      }
      productImagesMigrated += 1
    }
  }

  for (const doc of kycDocs) {
    const srcPath = resolveContained(resolvedSource, doc.objectKey)
    let srcRaw
    try {
      srcRaw = await fs.readFile(srcPath)
    } catch (err) {
      if (err?.code === 'ENOENT') {
        missingInSource.push({ type: 'seller_document', id: doc.id })
        continue
      }
      throw err
    }

    if (!execute) continue

    const plainBuf = isEncryptedEnvelope(srcRaw)
      ? decryptBuffer(srcRaw, parsedKey, { aad: doc.objectKey })
      : srcRaw
    const plainHash = sha256(plainBuf)
    const dstPath = resolveContained(resolvedTarget, doc.objectKey)

    let dstExists = false
    try {
      const existingDst = await fs.readFile(dstPath)
      dstExists = true
      const dstPlain = isEncryptedEnvelope(existingDst)
        ? decryptBuffer(existingDst, parsedKey, { aad: doc.objectKey })
        : null
      if (!dstPlain || sha256(dstPlain) !== plainHash) {
        throw new Error(`Destination encrypted KYC verification failed for seller_document id=${doc.id}; refusing to overwrite.`)
      }
      kycDocsVerifiedExisting += 1
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }

    if (!dstExists) {
      const encrypted = encryptBuffer(plainBuf, parsedKey, { aad: doc.objectKey })
      await fs.mkdir(path.dirname(dstPath), { recursive: true })
      await fs.writeFile(dstPath, encrypted, { flag: 'wx', mode: 0o600 })
      const written = await fs.readFile(dstPath)
      const roundTrip = decryptBuffer(written, parsedKey, { aad: doc.objectKey })
      if (sha256(roundTrip) !== plainHash) {
        throw new Error(`Post-encryption verification failed for seller_document id=${doc.id}`)
      }
      kycDocsMigrated += 1
    }
  }

  return {
    mode: execute ? 'execute' : 'dry_run',
    sourceRoot: resolvedSource,
    targetRoot: resolvedTarget,
    productImagesTotal: productImages.length,
    kycDocsTotal: kycDocs.length,
    missingInSourceCount: missingInSource.length,
    missingInSource,
    orphanedOnDiskCount: orphanedOnDisk.length,
    productImagesMigrated,
    productImagesVerifiedExisting,
    kycDocsMigrated,
    kycDocsVerifiedExisting,
  }
}

async function runCli() {
  const execute = process.argv.includes('--execute')
  const pool = createPool()
  try {
    const summary = await migrateStorage({ pool, execute })
    console.info('Storage migration summary:', JSON.stringify(summary, null, 2))
  } finally {
    await pool.end()
  }
}

const currentFile = path.resolve(fileURLToPath(import.meta.url))
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
}
