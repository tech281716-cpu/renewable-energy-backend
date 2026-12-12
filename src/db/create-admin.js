import dotenv from 'dotenv'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { createPool } from '../config/database.js'
import { recordAuditLog } from '../modules/audit/audit.repository.js'
import { createUser, findUserByEmail } from '../modules/auth/auth.repository.js'
import { emailSchema, parseWithSchema, strongPasswordSchema } from '../modules/auth/auth.validators.js'
import { hashPassword } from '../modules/auth/password.js'

const dbDir = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(dbDir, '../..')

dotenv.config({ path: path.join(backendDir, '.env') })

function parseCliArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--email' && argv[i + 1]) {
      args.email = argv[++i]
    } else if (token === '--name' && argv[i + 1]) {
      args.name = argv[++i]
    } else if (token.startsWith('--password')) {
      console.error('Refusing password on command line. Enter the password interactively when prompted.')
      process.exit(1)
    }
  }
  return args
}

function promptText(rl, question) {
  return new Promise((resolve) => rl.question(question, (answer) => resolve(answer)))
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      return reject(new Error('Interactive TTY is required for masked password entry.'))
    }
    const stdin = process.stdin
    const stdout = process.stdout
    stdout.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')

    let value = ''
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false)
        stdin.pause()
        stdin.removeListener('data', onData)
        stdout.write('\n')
        resolve(value)
        return
      }
      if (ch === '\u0003') {
        stdin.setRawMode(false)
        stdin.pause()
        stdin.removeListener('data', onData)
        stdout.write('\n')
        reject(new Error('Aborted by user.'))
        return
      }
      if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) {
          value = value.slice(0, -1)
          stdout.write('\b \b')
        }
        return
      }
      value += ch
      stdout.write('*')
    }
    stdin.on('data', onData)
  })
}

const adminInputSchema = z.object({
  email: emailSchema,
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(150),
  password: strongPasswordSchema,
})

const cliArgs = parseCliArgs(process.argv.slice(2))
const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
let emailInput = cliArgs.email
let nameInput = cliArgs.name

try {
  if (!emailInput) emailInput = await promptText(rl, 'Super Admin email: ')
  if (!nameInput) nameInput = await promptText(rl, 'Super Admin full name: ')
} finally {
  rl.close()
}

const passwordInput = await promptHidden('Super Admin password (min 10 chars, upper/lower/digit/special): ')
const confirmInput = await promptHidden('Confirm Super Admin password: ')

if (passwordInput !== confirmInput) {
  console.error('Passwords do not match.')
  process.exit(1)
}

const parsed = parseWithSchema(adminInputSchema, {
  email: emailInput,
  fullName: nameInput,
  password: passwordInput,
})

const pool = createPool()
try {
  const existing = await findUserByEmail(pool, parsed.email)
  if (existing) {
    console.error(`Refused: an account with email "${parsed.email}" already exists (role: ${existing.role}).`)
    process.exitCode = 1
  } else {
    const passwordHash = await hashPassword(parsed.password)
    const adminId = await createUser(pool, {
      email: parsed.email,
      fullName: parsed.fullName,
      passwordHash,
      role: 'admin',
      emailVerifiedAt: new Date(),
    })
    await recordAuditLog(pool, {
      actorId: adminId,
      action: 'admin.created',
      entityType: 'user',
      entityId: adminId,
      metadata: { role: 'admin', source: 'cli' },
    })
    console.info(`Super Admin created successfully (id: ${adminId}, email: ${parsed.email}).`)
  }
} finally {
  await pool.end()
}
