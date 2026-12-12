import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildDbSecurityOptions } from '../../src/config/db-security.js'

describe('buildDbSecurityOptions', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aminoweb-db-sec-'))
  const validCaPath = path.join(tempDir, 'ca.pem')
  const validPubPath = path.join(tempDir, 'public_key.pem')
  const privateKeyPath = path.join(tempDir, 'private_key.pem')
  const emptyPath = path.join(tempDir, 'empty.pem')

  fs.writeFileSync(validCaPath, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n')
  fs.writeFileSync(validPubPath, '-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----\n')
  fs.writeFileSync(privateKeyPath, '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n')
  fs.writeFileSync(emptyPath, '   \n')

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('returns empty options when no security env vars are configured', () => {
    const opts = buildDbSecurityOptions({})
    expect(opts).toEqual({})
    expect(opts.allowPublicKeyRetrieval).toBeUndefined()
  })

  it('configures verified TLS with rejectUnauthorized=true when DB_SSL_CA_PATH is set', () => {
    const opts = buildDbSecurityOptions({ DB_SSL_CA_PATH: validCaPath })
    expect(opts.ssl).toBeDefined()
    expect(opts.ssl.rejectUnauthorized).toBe(true)
    expect(opts.ssl.ca).toContain('-----BEGIN CERTIFICATE-----')
    expect(opts.allowPublicKeyRetrieval).toBeUndefined()
  })

  it('configures serverPublicKey when DB_SERVER_PUBLIC_KEY_PATH is set', () => {
    const opts = buildDbSecurityOptions({ DB_SERVER_PUBLIC_KEY_PATH: validPubPath })
    expect(opts.serverPublicKey).toContain('-----BEGIN PUBLIC KEY-----')
    expect(opts.allowPublicKeyRetrieval).toBeUndefined()
  })

  it('supports TEST_DB_* security overrides when preferTestEnv is true', () => {
    const opts = buildDbSecurityOptions(
      {
        DB_SERVER_PUBLIC_KEY_PATH: path.join(tempDir, 'missing.pem'),
        TEST_DB_SERVER_PUBLIC_KEY_PATH: validPubPath,
      },
      { preferTestEnv: true },
    )
    expect(opts.serverPublicKey).toContain('-----BEGIN PUBLIC KEY-----')
  })

  it('fails safely on missing, empty, or private-key files', () => {
    expect(() => buildDbSecurityOptions({ DB_SSL_CA_PATH: path.join(tempDir, 'missing.pem') })).toThrow()
    expect(() => buildDbSecurityOptions({ DB_SERVER_PUBLIC_KEY_PATH: emptyPath })).toThrow()
    expect(() => buildDbSecurityOptions({ DB_SERVER_PUBLIC_KEY_PATH: privateKeyPath })).toThrow()
    expect(() => buildDbSecurityOptions({ DB_SSL_CA_PATH: validPubPath })).toThrow()
  })
})
