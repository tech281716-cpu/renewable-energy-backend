import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decryptBuffer, encryptBuffer, isEncryptedEnvelope, parseEncryptionKey } from './kyc-crypto.js'
import { STORAGE_CLASSIFICATIONS, getStoragePolicy } from './storage-policies.js'

const storageDir = path.dirname(fileURLToPath(import.meta.url))
const defaultRoot = path.resolve(storageDir, '../../../private-uploads')

export const MAX_KYC_FILE_BYTES = 2 * 1024 * 1024
export const MAX_PRODUCT_IMAGE_BYTES = 2 * 1024 * 1024
export const MAX_PRODUCT_IMAGE_DIMENSION = 8000

export function detectSafeDocumentSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null

  // PDF: %PDF-
  if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46 && buffer[4] === 0x2d) {
    return { mimeType: 'application/pdf', ext: 'pdf' }
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' }
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' }
  }

  return null
}

function parsePngDimensions(buffer) {
  if (buffer.length < 24) return null
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return null
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  return width > 0 && height > 0 ? { width, height } : null
}

function parseJpegDimensions(buffer) {
  let offset = 2
  while (offset + 4 < buffer.length) {
    if (buffer[offset] !== 0xff) return null
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1
    if (offset >= buffer.length) return null
    const marker = buffer[offset]
    offset += 1
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > buffer.length) return null
    const length = buffer.readUInt16BE(offset)
    if (length < 2 || offset + length > buffer.length) return null
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSof && length >= 7) {
      const height = buffer.readUInt16BE(offset + 3)
      const width = buffer.readUInt16BE(offset + 5)
      return width > 0 && height > 0 ? { width, height } : null
    }
    offset += length
  }
  return null
}

function parseWebpDimensions(buffer) {
  if (buffer.length < 30) return null
  const chunk = buffer.subarray(12, 16).toString('ascii')
  if (chunk === 'VP8X' && buffer.length >= 30) {
    const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16))
    const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16))
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8 ' && buffer.length >= 30 && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
    const width = buffer.readUInt16LE(26) & 0x3fff
    const height = buffer.readUInt16LE(28) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
    const bits = buffer.readUInt32LE(21)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

export function detectSafeProductImageSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null

  let detected = null
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    const dims = parsePngDimensions(buffer)
    if (dims) detected = { mimeType: 'image/png', ext: 'png', ...dims }
  } else if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    const dims = parseJpegDimensions(buffer)
    if (dims) detected = { mimeType: 'image/jpeg', ext: 'jpg', ...dims }
  } else if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    const dims = parseWebpDimensions(buffer)
    if (dims) detected = { mimeType: 'image/webp', ext: 'webp', ...dims }
  }

  if (!detected) return null
  if (detected.width > MAX_PRODUCT_IMAGE_DIMENSION || detected.height > MAX_PRODUCT_IMAGE_DIMENSION) {
    return null
  }
  return detected
}

function validatePolicyPayload(policy, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const err = new Error('Uploaded file payload is empty.')
    err.status = 422
    err.code = 'empty_file'
    throw err
  }
  if (buffer.length > policy.maxBytes) {
    const err = new Error(`File exceeds maximum allowed size (${policy.maxBytes} bytes) for ${policy.purpose}.`)
    err.status = 413
    err.code = 'file_too_large'
    throw err
  }

  if (!policy.requireSignatureValidation) return null

  if (policy.allowedTypes.includes('document')) {
    const detected = detectSafeDocumentSignature(buffer)
    if (!detected) {
      const err = new Error('Only valid PDF, PNG, or JPEG documents are allowed.')
      err.status = 422
      err.code = 'invalid_file_type'
      throw err
    }
    return detected
  }

  if (policy.allowedTypes.includes('image')) {
    const detected = detectSafeProductImageSignature(buffer)
    if (!detected) {
      const err = new Error('Only valid PNG, JPEG, or WebP images are allowed.')
      err.status = 422
      err.code = 'invalid_file_type'
      throw err
    }
    return detected
  }

  if (policy.allowedTypes.includes('pdf')) {
    const detected = detectSafeDocumentSignature(buffer)
    if (!detected || detected.ext !== 'pdf') {
      const err = new Error('Only valid PDF files are allowed.')
      err.status = 422
      err.code = 'invalid_file_type'
      throw err
    }
    return detected
  }

  return null
}

export function createPrivateStorage({
  rootDir,
  env = process.env,
  encryptionKey,
} = {}) {
  const configuredRoot = rootDir || env.STORAGE_ROOT_DIR || env.PRIVATE_STORAGE_DIR
  const resolvedRoot = path.resolve(configuredRoot || defaultRoot)
  const rawEncKey = encryptionKey !== undefined ? encryptionKey : env.KYC_ENCRYPTION_KEY
  const allowLegacyPlaintextKyc = env.ALLOW_LEGACY_PLAINTEXT_KYC !== 'false'

  function resolveEncryptionKey({ required = false } = {}) {
    const hasKey = Boolean(String(rawEncKey || '').trim())
    if (!hasKey) {
      if (required && (env.NODE_ENV !== 'test' || env.REQUIRE_KYC_ENCRYPTION === 'true')) {
        return parseEncryptionKey(rawEncKey)
      }
      return null
    }
    return parseEncryptionKey(rawEncKey)
  }

  function resolveSafePath(objectKey) {
    if (
      typeof objectKey !== 'string' ||
      objectKey.includes('\0') ||
      objectKey.includes('..') ||
      path.isAbsolute(objectKey)
    ) {
      throw new Error('Invalid storage key')
    }
    const target = path.resolve(resolvedRoot, objectKey)
    if (!target.startsWith(resolvedRoot + path.sep)) {
      throw new Error('Path traversal blocked')
    }
    return target
  }

  async function saveByPurpose({ purpose, entityId, buffer, ext }) {
    const policy = getStoragePolicy(purpose)
    const safeEntityId = Number(entityId)
    if (!Number.isInteger(safeEntityId) || safeEntityId <= 0) {
      throw new Error(`Invalid entity ID for storage policy ${policy.purpose}`)
    }

    const detected = validatePolicyPayload(policy, buffer)
    const safeExt = detected?.ext || String(ext || '').replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (!safeExt) {
      throw new Error('Missing safe file extension.')
    }

    const objectKey = policy.buildRelativePath(safeEntityId, crypto.randomUUID(), safeExt)
    const targetPath = resolveSafePath(objectKey)

    let payloadToWrite = buffer
    if (policy.encrypt) {
      const key = resolveEncryptionKey({ required: true })
      if (key) {
        payloadToWrite = encryptBuffer(buffer, key, { aad: objectKey })
      }
    }

    await fs.mkdir(path.dirname(targetPath), { recursive: true })
    await fs.writeFile(targetPath, payloadToWrite, { flag: 'wx' })
    return {
      objectKey,
      classification: policy.classification,
      encrypted: payloadToWrite !== buffer,
      detected,
    }
  }

  async function readByPurpose({ purpose, objectKey }) {
    const policy = getStoragePolicy(purpose)
    const targetPath = resolveSafePath(objectKey)
    const rawBuffer = await fs.readFile(targetPath)

    if (policy.encrypt) {
      if (isEncryptedEnvelope(rawBuffer)) {
        const key = parseEncryptionKey(rawEncKey)
        return {
          buffer: decryptBuffer(rawBuffer, key, { aad: objectKey }),
          policy,
          encrypted: true,
        }
      }
      if (!allowLegacyPlaintextKyc) {
        const err = new Error('Unencrypted legacy private document blocked by strict encryption policy.')
        err.status = 500
        err.code = 'unencrypted_private_document'
        throw err
      }
    }

    return {
      buffer: rawBuffer,
      policy,
      encrypted: false,
    }
  }

  return {
    rootDir: resolvedRoot,
    usesExplicitRoot: Boolean(configuredRoot),

    async assertReady({ requireConfiguredInProduction = false } = {}) {
      if (requireConfiguredInProduction && !configuredRoot) {
        throw new Error(
          'Production startup aborted: STORAGE_ROOT_DIR (or PRIVATE_STORAGE_DIR) must be explicitly configured to persistent storage.',
        )
      }
      const isRailway = Boolean(env.RAILWAY_ENVIRONMENT || env.RAILWAY_SERVICE_ID)
      if (requireConfiguredInProduction && isRailway) {
        const mountPathRaw = String(env.RAILWAY_VOLUME_MOUNT_PATH || '').trim()
        if (!mountPathRaw) {
          throw new Error(
            'Railway production startup aborted: RAILWAY_VOLUME_MOUNT_PATH is missing (no Railway Volume mounted).',
          )
        }
        const resolvedMount = path.resolve(mountPathRaw)
        if (resolvedRoot !== resolvedMount && !resolvedRoot.startsWith(resolvedMount + path.sep)) {
          throw new Error(
            `Railway production startup aborted: STORAGE_ROOT_DIR "${resolvedRoot}" must be inside RAILWAY_VOLUME_MOUNT_PATH "${resolvedMount}".`,
          )
        }
      }
      await fs.mkdir(resolvedRoot, { recursive: true })
      const stat = await fs.stat(resolvedRoot)
      if (!stat.isDirectory()) {
        throw new Error(`Storage root "${resolvedRoot}" is not a directory.`)
      }
      for (const dir of ['public', 'controlled-public', 'private', 'quarantine']) {
        await fs.mkdir(path.join(resolvedRoot, dir), { recursive: true })
      }
      const probe = path.join(resolvedRoot, `.write-probe-${crypto.randomUUID()}`)
      await fs.writeFile(probe, 'ok', { flag: 'wx' })
      await fs.unlink(probe)
      return { rootDir: resolvedRoot, writable: true, railwayVolumeVerified: isRailway }
    },

    getStorageHealth() {
      return {
        classificationSupport: Object.values(STORAGE_CLASSIFICATIONS),
        explicitRootConfigured: Boolean(configuredRoot),
        encryptionConfigured: Boolean(String(rawEncKey || '').trim()),
      }
    },

    saveByPurpose,
    readByPurpose,

    async quarantineBuffer({ reason = 'unverified', buffer }) {
      const safeReason = String(reason || 'unverified').replace(/[^a-z0-9_-]/gi, '_').slice(0, 40)
      const objectKey = `quarantine/${safeReason}-${Date.now()}-${crypto.randomUUID()}.bin`
      const targetPath = resolveSafePath(objectKey)
      await fs.mkdir(path.dirname(targetPath), { recursive: true })
      await fs.writeFile(targetPath, Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer || '')), {
        flag: 'wx',
        mode: 0o600,
      })
      return { objectKey, classification: STORAGE_CLASSIFICATIONS.QUARANTINE }
    },

    async saveKycDocument({ sellerId, buffer, ext }) {
      const res = await saveByPurpose({
        purpose: 'seller_kyc',
        entityId: sellerId,
        buffer,
        ext,
      })
      return res.objectKey
    },

    async saveProductImage({ productId, buffer, ext }) {
      const res = await saveByPurpose({
        purpose: 'product_image',
        entityId: productId,
        buffer,
        ext,
      })
      return res.objectKey
    },

    async readDocument(objectKey) {
      const targetPath = resolveSafePath(objectKey)
      const rawBuffer = await fs.readFile(targetPath)
      if (isEncryptedEnvelope(rawBuffer)) {
        const key = parseEncryptionKey(rawEncKey)
        return decryptBuffer(rawBuffer, key, { aad: objectKey })
      }
      return rawBuffer
    },

    async deleteDocument(objectKey) {
      if (!objectKey) return
      try {
        const targetPath = resolveSafePath(objectKey)
        await fs.unlink(targetPath)
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err
      }
    },
  }
}
