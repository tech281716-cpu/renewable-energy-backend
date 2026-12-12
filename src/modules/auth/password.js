import crypto from 'node:crypto'

export const SCRYPT_N = 32768
export const SCRYPT_R = 8
export const SCRYPT_P = 1
export const SCRYPT_KEYLEN = 64
export const SCRYPT_MAXMEM = 64 * 1024 * 1024
export const MIN_PASSWORD_LENGTH = 10
export const MAX_PASSWORD_LENGTH = 128

const MAX_CONCURRENT_HASHES = 4
let activeHashes = 0
const waitQueue = []

async function acquireHashSlot() {
  if (activeHashes < MAX_CONCURRENT_HASHES) {
    activeHashes += 1
    return
  }
  await new Promise((resolve) => waitQueue.push(resolve))
  activeHashes += 1
}

function releaseHashSlot() {
  activeHashes = Math.max(0, activeHashes - 1)
  const next = waitQueue.shift()
  if (next) next()
}

function scryptAsync(password, saltHex, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, saltHex, keylen, options, (err, derivedKey) => {
      if (err) return reject(err)
      return resolve(derivedKey)
    })
  })
}

export function assertPasswordBounds(password) {
  if (typeof password !== 'string') {
    throw new TypeError('Password must be a string.')
  }
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new RangeError(`Password length must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`)
  }
}

export async function hashPassword(password) {
  assertPasswordBounds(password)
  const saltHex = crypto.randomBytes(16).toString('hex')
  await acquireHashSlot()
  try {
    const derived = await scryptAsync(password, saltHex, SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: SCRYPT_MAXMEM,
    })
    return `scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${saltHex}$${derived.toString('hex')}`
  } finally {
    releaseHashSlot()
  }
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false
  if (password.length < 1 || password.length > MAX_PASSWORD_LENGTH) return false

  const parts = storedHash.split('$')
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false

  const paramPairs = Object.fromEntries(
    parts[1].split(',').map((pair) => {
      const [k, v] = pair.split('=')
      return [k, Number(v)]
    }),
  )
  const N = paramPairs.N
  const r = paramPairs.r
  const p = paramPairs.p
  const saltHex = parts[2]
  const expectedHex = parts[3]

  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || !saltHex || !expectedHex) {
    return false
  }

  let expectedBuf
  try {
    expectedBuf = Buffer.from(expectedHex, 'hex')
  } catch {
    return false
  }
  if (expectedBuf.length === 0) return false

  await acquireHashSlot()
  try {
    const derived = await scryptAsync(password, saltHex, expectedBuf.length, {
      N,
      r,
      p,
      maxmem: Math.max(SCRYPT_MAXMEM, 128 * N * r * 2),
    })
    if (derived.length !== expectedBuf.length) return false
    return crypto.timingSafeEqual(derived, expectedBuf)
  } catch {
    return false
  } finally {
    releaseHashSlot()
  }
}
