import 'server-only'

import { Client as NeonClient } from '@neondatabase/serverless'
import { Client as PgClient } from 'pg'

/** Pin a direct database session. Transaction-mode pooling cannot hold this lock. */
export function withMailSendLock<T>(id: string, run: (check: () => Promise<void>) => Promise<T>): Promise<T | null> {
  return withSessionLock('602519', id, run)
}

export function withScheduledMailingsLock<T>(run: (check: () => Promise<void>) => Promise<T>): Promise<T | null> {
  return withSessionLock('602521', 'mailing.send', run)
}

async function withSessionLock<T>(namespace: string, id: string, run: (check: () => Promise<void>) => Promise<T>): Promise<T | null> {
  const raw = process.env.DATABASE_URL || process.env.POSTGRES_PRISMA_URL || process.env.POSTGRES_URL || process.env.POSTGRES_URL_NON_POOLING
  if (!raw) throw new Error('mail_send_database_unavailable')
  const connectionString = raw.replace('-pooler.', '.')
  const url = new URL(connectionString)
  const Client = url.hostname.endsWith('.neon.tech') ? NeonClient : PgClient
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, keepAlive: true })
  const query = (statement: string, values: string[] = []) => client instanceof NeonClient
    ? client.query(statement, values) : client.query(statement, values)
  let usable = true
  client.on('error', () => { usable = false })
  client.on('end', () => { usable = false })
  try {
    await client.connect()
    const result = await query('SELECT pg_try_advisory_lock($1::int, hashtext($2)) AS acquired', [namespace, id])
    if (!result.rows[0]?.acquired) return null
    return await run(async () => {
      if (!usable) throw new Error('mail_send_ownership_lost')
      await query('SELECT 1')
    })
  } finally {
    await client.end().catch(() => undefined)
  }
}
