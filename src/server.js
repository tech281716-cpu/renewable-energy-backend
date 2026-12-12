import dotenv from 'dotenv'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { createPool } from './config/database.js'
import { readEnv } from './config/env.js'
import { runDeploymentSeedIfEnabled } from './db/deployment-seed.js'
import { createPrivateStorage } from './services/storage/private-storage.js'

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)) })

const config = readEnv()
const storage = createPrivateStorage()
await storage.assertReady({ requireConfiguredInProduction: config.NODE_ENV === 'production' })

const host = config.HOST || (config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1')
const pool = createPool(config)
await pool.query('SELECT 1')
await runDeploymentSeedIfEnabled({ pool, storage })
const server = createServer(createApp({ pool, storage }))
let shuttingDown = false

server.listen(config.PORT, host, () => {
  console.info(JSON.stringify({ event: 'server_started', host, port: config.PORT, environment: config.NODE_ENV }))
})

function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.info(JSON.stringify({ event: 'server_shutdown', signal }))
  const timeout = setTimeout(() => process.exit(1), 10_000)
  timeout.unref()
  server.close(async () => {
    await pool.end()
    clearTimeout(timeout)
    process.exit(0)
  })
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
