import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

type GlobalPool = typeof globalThis & { __maverickPool?: Pool }
const sharedGlobal = globalThis as GlobalPool

function getDb() {
  if (!sharedGlobal.__maverickPool) {
    const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL
    if (!connectionString) throw new Error('DATABASE_URL is required to connect to Neon.')
    sharedGlobal.__maverickPool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    })
  }
  return drizzle(sharedGlobal.__maverickPool, { schema })
}

export const db = new Proxy({} as ReturnType<typeof drizzle>, {
  get(_target, property) {
    const client = getDb()
    const value = Reflect.get(client, property, client)
    return typeof value === 'function' ? value.bind(client) : value
  },
})
