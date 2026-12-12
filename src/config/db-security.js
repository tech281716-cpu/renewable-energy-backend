import fs from 'node:fs'
import path from 'node:path'

function readValidatedPemFile(filePath, { label, requiredMarkers, forbiddenMarkers = [] }) {
  const trimmed = String(filePath || '').trim()
  if (!trimmed) return null

  const resolved = path.resolve(trimmed)
  let content
  try {
    content = fs.readFileSync(resolved, 'utf8')
  } catch (err) {
    throw new Error(`Unable to read ${label} at "${resolved}": ${err.message}`)
  }

  const normalized = content.trim()
  if (!normalized) {
    throw new Error(`${label} at "${resolved}" is empty.`)
  }

  for (const forbidden of forbiddenMarkers) {
    if (normalized.includes(forbidden)) {
      throw new Error(`${label} at "${resolved}" must not contain "${forbidden}".`)
    }
  }

  const hasRequiredMarker = requiredMarkers.some((marker) => normalized.includes(marker))
  if (!hasRequiredMarker) {
    throw new Error(`${label} at "${resolved}" is not a valid PEM file.`)
  }

  return normalized
}

/**
 * Builds explicit, environment-driven TLS or RSA public-key options for mysql2.
 *
 * Security notes:
 * - Prefers verified TLS (`ssl: { ca, rejectUnauthorized: true }`) when DB_SSL_CA_PATH is set.
 * - Supports `serverPublicKey` via DB_SERVER_PUBLIC_KEY_PATH for local caching_sha2_password
 *   exchange when verified TLS cannot be used (e.g. local auto-generated certs without IP SANs).
 *   Note: `serverPublicKey` encrypts password exchange only and does not encrypt query traffic.
 * - Never enables `allowPublicKeyRetrieval` or `rejectUnauthorized: false`.
 */
export function buildDbSecurityOptions(source = process.env, { preferTestEnv = false } = {}) {
  const sslCaPath = preferTestEnv
    ? source.TEST_DB_SSL_CA_PATH || source.DB_SSL_CA_PATH
    : source.DB_SSL_CA_PATH
  const serverPublicKeyPath = preferTestEnv
    ? source.TEST_DB_SERVER_PUBLIC_KEY_PATH || source.DB_SERVER_PUBLIC_KEY_PATH
    : source.DB_SERVER_PUBLIC_KEY_PATH

  const options = {}

  const caPem = readValidatedPemFile(sslCaPath, {
    label: 'MySQL TLS CA certificate',
    requiredMarkers: ['-----BEGIN CERTIFICATE-----'],
    forbiddenMarkers: ['PRIVATE KEY'],
  })
  if (caPem) {
    options.ssl = {
      ca: caPem,
      rejectUnauthorized: true,
    }
  }

  const publicKeyPem = readValidatedPemFile(serverPublicKeyPath, {
    label: 'MySQL server RSA public key',
    requiredMarkers: ['-----BEGIN PUBLIC KEY-----', '-----BEGIN RSA PUBLIC KEY-----'],
    forbiddenMarkers: ['PRIVATE KEY'],
  })
  if (publicKeyPem) {
    options.serverPublicKey = publicKeyPem
  }

  return options
}
