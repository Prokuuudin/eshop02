// Daily GrinS -> Hairshop Pro client sync (Plesk Scheduled Task). See docs/tasks/grins-client-sync.md.
//
//   npx tsx scripts/sync-grins-clients.ts --scheduled   writes only when GRINS_CLIENTS_SYNC_ENABLED=true
//   npx tsx scripts/sync-grins-clients.ts --dry-run     READ ONLY transaction: prints counts, writes nothing
//
// Exit codes: 0 completed / skipped / disabled / dry run ok; 1 halted or failed (operator e-mailed).
// Output is aggregate only: no names, e-mails or phones are printed.
import { config } from 'dotenv'
import { randomBytes, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { readFtpsRunFilesSnapshot } from '@/lib/sync/ftps-client'
import { sendClientSyncAlert } from '@/lib/sync/grins-clients/alert'
import type { SqlTx } from '@/lib/sync/grins-clients/db'
import { runGrinsClientSync } from '@/lib/sync/grins-clients/run'
import { CLIENTS_MANIFEST_MAX_BYTES, CLIENTS_XML_MAX_BYTES, getClientsFtpsConfig } from '@/lib/sync/grins-clients/source'

config({ path: '.env.local' })

async function main(): Promise<number> {
  const scheduled = process.argv.includes('--scheduled')
  const dryRun = process.argv.includes('--dry-run')
  if (scheduled === dryRun) throw new Error('pass exactly one of --scheduled or --dry-run')
  const { prisma } = await import('@/lib/prisma')
  try {
    const outcome = await runGrinsClientSync({
      env: process.env,
      readRunFiles: () => readFtpsRunFilesSnapshot(getClientsFtpsConfig(process.env), {
        xmlMaxBytes: CLIENTS_XML_MAX_BYTES,
        manifestMaxBytes: CLIENTS_MANIFEST_MAX_BYTES,
        onRetry: (retry) => console.log(JSON.stringify({ event: 'grins_client_ftps_retry', ...retry })),
      }),
      transaction: (fn, { readOnly }) => prisma.$transaction(async (tx) => {
        if (readOnly) await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
        const sql: SqlTx = {
          query: async <T,>(text: string, params: unknown[] = []) => {
            if (/^\s*(SET|LOCK)\b/iu.test(text)) {
              await tx.$executeRawUnsafe(text, ...params)
              return [] as T[]
            }
            return tx.$queryRawUnsafe<T[]>(text, ...params)
          },
        }
        return fn(sql)
      }, { timeout: 120_000, maxWait: 15_000 }),
      hashPassword: () => bcrypt.hash(randomBytes(32).toString('hex'), 12),
      newId: () => randomUUID(),
      sendAlert: (alert) => sendClientSyncAlert(alert),
    }, { dryRun })
    console.log(JSON.stringify({ event: 'grins_client_sync_complete', ...outcome }))
    return outcome.exitCode
  } finally {
    await prisma.$disconnect()
  }
}

main().then((code) => { process.exitCode = code }).catch((err) => {
  console.error(JSON.stringify({ event: 'grins_client_sync_fatal', error: String(err) }))
  process.exitCode = 1
})
