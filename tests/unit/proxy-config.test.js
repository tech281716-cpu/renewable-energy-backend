import { describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'

const dummyPool = { query: async () => [[]], execute: async () => [[]] }

describe('Railway reverse proxy configuration', () => {
  it('defaults trust proxy to false when TRUSTED_PROXIES is empty', () => {
    const app = createApp({ pool: dummyPool, serveFrontend: false, trustedProxies: '' })
    expect(app.get('trust proxy')).toBe(false)
  })

  it('parses numeric hop count TRUSTED_PROXIES cleanly', () => {
    const app = createApp({ pool: dummyPool, serveFrontend: false, trustedProxies: '1' })
    expect(app.get('trust proxy')).toBe(1)
  })

  it('parses comma-separated proxy ranges/names cleanly', () => {
    const app = createApp({ pool: dummyPool, serveFrontend: false, trustedProxies: 'loopback, uniquelocal' })
    expect(app.get('trust proxy')).toEqual(['loopback', 'uniquelocal'])
  })
})
