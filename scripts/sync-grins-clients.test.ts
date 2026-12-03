import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

// sync:clients:* runs as a Plesk Scheduled Task that gets DATABASE_URL only from .env.local
// (same as sync:products:* / sync:stocks:scheduled). @/lib/prisma creates the client on import,
// and static imports run before config(), so anything that reaches it must be imported in main().
describe('sync:clients env loading', () => {
  const script = readFileSync('scripts/sync-grins-clients.ts', 'utf-8')
  const staticImports = script.split('\n').filter((line) => line.startsWith('import '))

  it('loads .env.local before the Prisma client is created', () => {
    expect(script).toContain("config({ path: '.env.local' })")
    for (const mod of ['@/lib/prisma', '@/lib/marketing-suppression']) {
      expect(staticImports.filter((line) => line.includes(`'${mod}'`))).toEqual([])
      expect(script).toContain(`await import('${mod}')`)
    }
  })
})
