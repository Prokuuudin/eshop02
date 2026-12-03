import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import type { RunFilesSnapshot } from '../ftps-client'
import type { SqlTx } from './db'
import { runGrinsClientSync, type ClientSyncDeps } from './run'
import { CONFLICTS_KEY, STATE_KEY, type ClientSyncState, type ConflictRegistry } from './state'
import { row, SCHEMA_SQL, snapshot } from './test-fixtures'

vi.mock('@/lib/observability', () => ({ logOperationalEvent: vi.fn() }))

const T0 = new Date('2026-12-04T18:00:00.000Z')
const hours = (h: number) => new Date(T0.getTime() + h * 3_600_000)
// Twelve GrinS clients: 1-10 are new and clean, 21 matches a dormant Pro account, 22 an activated one.
const baseRows = () => [
  ...Array.from({ length: 10 }, (_, i) => row(String(i + 1))),
  row('21', { name: 'Anna Bērziņa', email: 'anna@example.invalid', phone: '29000001' }),
  row('22', { name: 'Ivars Ozols', email: 'ivars-new@example.invalid', phone: '29000002' }),
]

let db: PGlite
let clock: Date
let source: RunFilesSnapshot
let alerts: unknown[]
let ids: number

const q = async <T,>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows

function deps(over: Partial<ClientSyncDeps> = {}): ClientSyncDeps {
  return {
    env: { GRINS_CLIENTS_SYNC_ENABLED: 'true', GRINS_CLIENTS_MIN_ROWS: '5' },
    readRunFiles: async () => source,
    transaction: async (fn, { readOnly }) => db.transaction(async (tx) => {
      if (readOnly) await tx.query('SET TRANSACTION READ ONLY')
      const sql: SqlTx = { query: async <T,>(text: string, params: unknown[] = []) => (await tx.query<T>(text, params)).rows }
      return fn(sql)
    }),
    loadErasureEmails: async () => new Set(['erased-person@example.invalid']),
    hashPassword: async () => 'bcrypt-test-hash',
    newId: () => `new-${++ids}`,
    sendAlert: async (alert) => { alerts.push(alert); return 'sent' },
    now: () => clock,
    ...over,
  }
}

async function users() {
  return q<{ id: string; email: string; name: string | null; phone: string | null; cardNumber: string | null; passwordHash: string;
    mustChangePassword: boolean; marketingConsent: boolean; bonusPoints: number }>(
    'SELECT id, email, name, phone, "cardNumber", "passwordHash", "mustChangePassword", "marketingConsent", "bonusPoints" FROM "User" ORDER BY id')
}
const kv = async <T,>(key: string) => (await q<{ value: T }>('SELECT value FROM "KeyValueSetting" WHERE key = $1', [key]))[0]?.value

beforeEach(async () => {
  db = new PGlite()
  await db.exec(SCHEMA_SQL)
  await db.exec(`
    INSERT INTO "User" (id, email, "passwordHash", name, "cardNumber", "mustChangePassword", "updatedAt") VALUES
      ('dormant', 'anna@example.invalid', 'old-hash', 'Anna Berzina', '21', true, now()),
      ('active', 'ivars@example.invalid', 'user-hash', 'Ivars Ozols', '22', false, now());
    INSERT INTO "Session" (id, "userId", "tokenHash", "expiresAt") VALUES ('s1', 'active', 't1', now() + interval '1 day');`)
  clock = hours(1)
  source = snapshot(baseRows(), T0)
  alerts = []
  ids = 0
})

afterEach(async () => { await db.close() })

describe('runGrinsClientSync', () => {
  it('does nothing unless enabled', async () => {
    expect(await runGrinsClientSync(deps({ env: {} }))).toEqual({ status: 'disabled', exitCode: 0 })
    expect((await users()).length).toBe(2)
  })

  it('creates dormant accounts, fills the dormant phone and name, and leaves the activated account alone', async () => {
    const out = await runGrinsClientSync(deps())
    expect(out).toMatchObject({ status: 'completed', exitCode: 0 })
    expect(out.run?.counts).toMatchObject({ created: 10, phoneFilled: 1, nameFixed: 1 })
    const all = await users()
    const created = all.filter(u => u.id.startsWith('new-'))
    expect(created).toHaveLength(10)
    expect(created.every(u => u.mustChangePassword && !u.marketingConsent && u.bonusPoints === 0 && u.passwordHash === 'bcrypt-test-hash')).toBe(true)
    expect(all.find(u => u.id === 'dormant')).toMatchObject({ name: 'Anna Bērziņa', phone: '29000001', passwordHash: 'old-hash' })
    expect(all.find(u => u.id === 'active')).toMatchObject({ email: 'ivars@example.invalid', phone: null, passwordHash: 'user-hash' })
    const state = await kv<ClientSyncState>(STATE_KEY)
    expect(state?.lastSuccess).toMatchObject({ status: 'completed', sourceRunId: source.selection.runId, grinsRows: 12 })
    expect([...(state?.lastSuccess?.changes?.created ?? [])].sort()).toEqual(created.map(u => u.id).sort())
    expect(state?.lastSuccess?.changes).toMatchObject({ phoneFilled: ['dormant'], nameFixed: ['dormant'] })
    expect(alerts).toEqual([])
    expect((await q('SELECT 1 FROM "InvitationToken"')).length).toBe(0)
  })

  it('is idempotent: the same export is skipped, a newer export with the same data writes nothing new', async () => {
    await runGrinsClientSync(deps())
    const before = await users()
    expect(await runGrinsClientSync(deps())).toMatchObject({ status: 'skipped', exitCode: 0 })
    source = snapshot(baseRows(), hours(24))
    clock = hours(25)
    const again = await runGrinsClientSync(deps())
    expect(again.run?.counts).toMatchObject({ created: 0, phoneFilled: 0, nameFixed: 0 })
    expect(await users()).toEqual(before)
  })

  it('keeps one entry per conflict across runs and drops resolved ones', async () => {
    source = snapshot([...baseRows(), row('30', { blocked: 'true' }), row('31', { blocked: 'true' })], T0)
    await runGrinsClientSync(deps())
    const first = await kv<ConflictRegistry>(CONFLICTS_KEY)
    expect(Object.keys(first!.items).sort()).toEqual(['BLOCKED_IN_GRINS:30', 'BLOCKED_IN_GRINS:31'])
    // Client 31 was unblocked in GrinS: the conflict is resolved and the account is created.
    source = snapshot([...baseRows(), row('30', { blocked: 'true' }), row('31')], hours(24))
    clock = hours(25)
    const out = await runGrinsClientSync(deps())
    const second = await kv<ConflictRegistry>(CONFLICTS_KEY)
    expect(Object.keys(second!.items)).toEqual(['BLOCKED_IN_GRINS:30'])
    expect(second!.items['BLOCKED_IN_GRINS:30'].firstSeenAt).toBe(first!.items['BLOCKED_IN_GRINS:30'].firstSeenAt)
    expect(out.run?.counts).toMatchObject({ created: 1, conflictsOpen: 1, conflictsNew: 0, conflictsResolved: 1 })
    expect(JSON.stringify(second)).not.toMatch(/example\.invalid|Klients/u)
  })

  it('halts on too many changes: nothing written, status recorded, operator alerted', async () => {
    const out = await runGrinsClientSync(deps({ env: { GRINS_CLIENTS_SYNC_ENABLED: 'true', GRINS_CLIENTS_MIN_ROWS: '5', GRINS_CLIENTS_MAX_CREATES: '3' } }))
    expect(out).toMatchObject({ status: 'halted', exitCode: 1 })
    expect(out.reason).toMatch(/10 new accounts \(limit 3\)/u)
    expect((await users()).length).toBe(2)
    expect((await users()).find(u => u.id === 'dormant')?.phone).toBeNull()
    expect(await kv(CONFLICTS_KEY)).toBeUndefined()
    expect((await kv<ClientSyncState>(STATE_KEY))?.lastRun).toMatchObject({ status: 'halted' })
    expect(alerts).toEqual([expect.objectContaining({ status: 'halted', sourceRunId: source.selection.runId })])
  })

  it('rolls back everything when a write fails half-way', async () => {
    await db.exec(`INSERT INTO "User" (id, email, "passwordHash", "updatedAt") VALUES ('race', 'k5@example.invalid', 'x', now())`)
    // Planned on a snapshot that did not see the racing row: the INSERT hits the unique e-mail.
    const realQuery = deps().transaction
    const out = await runGrinsClientSync(deps({
      transaction: (fn, opts) => realQuery(async (tx) => fn({
        query: async <T,>(sql: string, params?: unknown[]) => {
          const rows = await tx.query<T>(sql, params)
          return sql.includes('FROM "User" u\n') || sql.trimEnd().endsWith('FROM "User" u')
            ? (rows as Array<{ email: string }>).filter(r => r.email !== 'k5@example.invalid') as T[] : rows
        },
      }), opts),
    }))
    expect(out).toMatchObject({ status: 'failed', exitCode: 1 })
    expect((await users()).map(u => u.id).sort()).toEqual(['active', 'dormant', 'race'])
    expect((await users()).find(u => u.id === 'dormant')?.phone).toBeNull()
    expect(alerts).toHaveLength(1)
  })

  it('halts on a stale export, an older export, a row drop and a broken contract', async () => {
    clock = hours(40)
    expect(await runGrinsClientSync(deps())).toMatchObject({ status: 'halted', reason: expect.stringMatching(/h old/u) })

    clock = hours(1)
    await runGrinsClientSync(deps())
    source = snapshot(baseRows(), hours(-5))
    expect(await runGrinsClientSync(deps())).toMatchObject({ status: 'halted', reason: expect.stringMatching(/older than the last applied/u) })

    source = snapshot(baseRows().slice(0, 6), hours(2))
    clock = hours(3)
    expect(await runGrinsClientSync(deps())).toMatchObject({ status: 'halted', reason: expect.stringMatching(/dropped from 12 to 6/u) })

    source = snapshot(baseRows(), hours(2), { kind: 'products' })
    expect(await runGrinsClientSync(deps())).toMatchObject({ status: 'halted', reason: expect.stringMatching(/kind/u) })
    expect(alerts).toHaveLength(4)
  })

  it('reports an FTPS failure and an invalid limit as failed', async () => {
    expect(await runGrinsClientSync(deps({ readRunFiles: async () => { throw new Error('530 Login incorrect') } })))
      .toMatchObject({ status: 'failed', reason: '530 Login incorrect' })
    expect(await runGrinsClientSync(deps({ env: { GRINS_CLIENTS_SYNC_ENABLED: 'true', GRINS_CLIENTS_MAX_CREATES: '-1' } })))
      .toMatchObject({ status: 'failed', reason: expect.stringMatching(/GRINS_CLIENTS_MAX_CREATES/u) })
  })

  it('dry run: read-only, counts only, no status and no e-mail, even when disabled', async () => {
    const out = await runGrinsClientSync(deps({ env: { GRINS_CLIENTS_MIN_ROWS: '5' } }), { dryRun: true })
    expect(out).toMatchObject({ status: 'completed', run: { dryRun: true, counts: { created: 10, phoneFilled: 1, nameFixed: 1 } } })
    expect((await users()).length).toBe(2)
    expect(await kv(STATE_KEY)).toBeUndefined()
    expect(alerts).toEqual([])
  })

  it('reads the erased e-mails in the run transaction and accepts an inactive revocation registry without cards', async () => {
    await db.exec(`INSERT INTO "KeyValueSetting" (key, value, "updatedAt") VALUES ('revoked-client-cards:v1', '{"active":false}', now())`)
    source = snapshot([...baseRows(), row('30', { email: 'erased-person@example.invalid' })], T0)
    const seen: SqlTx[] = []
    const out = await runGrinsClientSync(deps({ loadErasureEmails: async (tx) => { seen.push(tx); return new Set(['erased-person@example.invalid']) } }))
    expect(out).toMatchObject({ status: 'completed', exitCode: 0 })
    expect(seen).toHaveLength(1)
    expect(out.run?.counts).toMatchObject({ created: 10, skipped: { 'new: e-mail erased (GDPR) in Pro': 1 } })
    expect((await users()).some(u => u.email === 'erased-person@example.invalid')).toBe(false)
  })

  it('skips without writing while another run holds the lock', async () => {
    const out = await runGrinsClientSync(deps({
      transaction: (fn, opts) => deps().transaction(async (tx) => {
        const lock = (sql: string) => sql.includes('pg_try_advisory_xact_lock')
        return fn({ query: async <T,>(sql: string, params?: unknown[]) => (lock(sql) ? [{ locked: false }] as T[] : tx.query<T>(sql, params)) })
      }, opts),
    }))
    expect(out).toMatchObject({ status: 'skipped', exitCode: 0 })
    expect((await users()).length).toBe(2)
  })
})
