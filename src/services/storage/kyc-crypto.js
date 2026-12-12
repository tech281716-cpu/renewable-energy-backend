import crypto from 'node:crypto'

const ENVELOPE_MAGIC = Buffer.from('AWENC1', 'ascii') // 6 bytes
const ENVELOPE_VERSION = 0x01 // 1 byte
const IV_LENGTH = 12
const TAG_LENGTH = 16
const HEADER_LENGTH = ENVELOPE_MAGIC.length + 1 + IV_LENGTH + TAG_LENGTH

export function parseEncryptionKey(rawKey) {
  const value = String(rawKey || '').trim()
  if (!value) {
    const err = new Error('KYC_ENCRYPTION_KEY is required for encrypted document storage.')
    err.status = 500
    err.code = 'encryption_key_missing'
    throw err
  }

  let keyBuffer = null
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    keyBuffer = Buffer.from(value, 'hex')
  } else {
    const b64 = Buffer.from(value, 'base64')
    if (b64.length === 32) {
      keyBuffer = b64
    }
  }

  if (!keyBuffer || keyBuffer.length !== 32) {
    const err = new Error('KYC_ENCRYPTION_KEY must be a 32-byte key (64 hex chars or base64-encoded 32 bytes).')
    err.status = 500
    err.code = 'encryption_key_invalid'
    throw err
  }

  if (keyBuffer.every((b) => b === 0)) {
    const err = new Error('KYC_ENCRYPTION_KEY must not be an all-zero key.')
    err.status = 500
    err.code = 'encryption_key_invalid'
    throw err
  }

  return keyBuffer
}

export function isEncryptedEnvelope(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length > HEADER_LENGTH &&
    buffer.subarray(0, ENVELOPE_MAGIC.length).equals(ENVELOPE_MAGIC)
  )
}

export function encryptBuffer(plaintextBuffer, rawKey, { aad = '' } = {}) {
  if (!Buffer.isBuffer(plaintextBuffer)) {
    throw new Error('Plaintext payload must be a Buffer.')
  }
  const key = Buffer.isBuffer(rawKey) ? rawKey : parseEncryptionKey(rawKey)
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  if (aad) {
    cipher.setAAD(Buffer.from(String(aad), 'utf8'))
  }
  const ciphertext = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()])
  const authTag = cipher.getAuthTag()

  return Buffer.concat([ENVELOPE_MAGIC, Buffer.from([ENVELOPE_VERSION]), iv, authTag, ciphertext])
}

export function decryptBuffer(encryptedBuffer, rawKey, { aad = '' } = {}) {
  if (!isEncryptedEnvelope(encryptedBuffer)) {
    const err = new Error('Invalid encrypted document envelope.')
    err.status = 500
    err.code = 'encrypted_envelope_invalid'
    throw err
  }

  const version = encryptedBuffer[ENVELOPE_MAGIC.length]
  if (version !== ENVELOPE_VERSION) {
    const err = new Error(`Unsupported encrypted document version: ${version}`)
    err.status = 500
    err.code = 'encrypted_envelope_unsupported'
    throw err
  }

  const key = Buffer.isBuffer(rawKey) ? rawKey : parseEncryptionKey(rawKey)
  const ivStart = ENVELOPE_MAGIC.length + 1
  const tagStart = ivStart + IV_LENGTH
  const dataStart = tagStart + TAG_LENGTH

  const iv = encryptedBuffer.subarray(ivStart, tagStart)
  const authTag = encryptedBuffer.subarray(tagStart, dataStart)
  const ciphertext = encryptedBuffer.subarray(dataStart)

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    if (aad) {
      decipher.setAAD(Buffer.from(String(aad), 'utf8'))
    }
    decipher.setAuthTag(authTag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch (err) {
    const wrapped = new Error('Failed to decrypt confidential document: invalid key or tampered file.')
    wrapped.status = 500
    wrapped.code = 'document_decryption_failed'
    wrapped.cause = err
    throw wrapped
  }
}
