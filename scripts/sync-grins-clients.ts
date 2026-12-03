// Daily GrinS -> Hairshop Pro client sync (Plesk Scheduled Task). See docs/tasks/grins-client-sync.md.
//
//   npm run sync:clients:scheduled   writes only when GRINS_CLIENTS_SYNC_ENABLED=true
//   npm run sync:clients:dry-run     READ ONLY transaction: prints counts, writes nothing
// (node --conditions=react-server --import tsx: the marketing suppression module is server-only)
//
// Exit codes: 0 completed / skipped / disabled / dry run ok; 1 halted or failed (operator e-mailed).
// Output is aggregate only: no names, e-mails or phones are printed.
import { config } from 'dotenv'
import { randomBytes, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { readFtpsRunFilesSnapshot } from '@/lib/sync/ftps-client'
import { sendClientSyncAlert } from '@/lib/sync/grins-clients/alert'
import { prismaClientSyncTransaction } from '@/lib/sync/grins-clients/prisma-transaction'
import { runGrinsClientSync } from '@/lib/sync/grins-clients/run'
import { CLIENTS_MANIFEST_MAX_BYTES, CLIENTS_XML_MAX_BYTES, getClientsFtpsConfig } from '@/lib/sync/grins-clients/source'

// Same as scripts/sync-products.ts: the Plesk Scheduled Task gets its environment only from
// .env.local in the working directory. Modules that create the Prisma client on import
// (@/lib/prisma, @/lib/marketing-suppression) are loaded in main(), after this call:
// static imports run before it.
config({ path: '.env.local' })

async function main(): Promise<number> {
  const scheduled = process.argv.includes('--scheduled')
  const dryRun = process.argv.includes('--dry-run')
  if (scheduled === dryRun) throw new Error('pass exactly one of --scheduled or --dry-run')
  const { prisma } = await import('@/lib/prisma')
  const { erasureSuppressedEmails } = await import('@/lib/marketing-suppression')
  try {
    const outcome = await runGrinsClientSync({
      env: process.env,
      readRunFiles: () => readFtpsRunFilesSnapshot(getClientsFtpsConfig(process.env), {
        xmlMaxBytes: CLIENTS_XML_MAX_BYTES,
        manifestMaxBytes: CLIENTS_MANIFEST_MAX_BYTES,
        onRetry: (retry) => console.log(JSON.stringify({ event: 'grins_client_ftps_retry', ...retry })),
      }),
      transaction: prismaClientSyncTransaction(prisma),
      loadErasureEmails: (tx) => erasureSuppressedEmails(tx.query),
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
