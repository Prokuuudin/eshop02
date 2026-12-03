import type { ExtendedPrismaClient } from '@/lib/prisma'
import type { SqlTx } from './db'
import type { ClientSyncDeps } from './run'

/**
 * ClientSyncDeps.transaction on Prisma: one interactive transaction per call (Neon adapter in
 * production, pg adapter locally). SET/LOCK statements return no rows, so they go through
 * $executeRawUnsafe; everything else through $queryRawUnsafe with positional parameters.
 */
export function prismaClientSyncTransaction(prisma: ExtendedPrismaClient): ClientSyncDeps['transaction'] {
  return (fn, { readOnly }) => prisma.$transaction(async (tx) => {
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
  }, { timeout: 120_000, maxWait: 15_000 })
}
