// SQL of the GrinS client sync. Written against a minimal query interface so the same
// statements run on Prisma (production) and PGlite (tests). The write statements are the ones
// of the approved one-time import of 2026-12-03 (set-based unnest, guard conditions, row counts
// compared with the plan; any difference aborts the whole transaction).
import { normalizeCardNumber } from '@/lib/card-number'
import type { ClientPlan, ProState, ProUser } from './plan'

export interface SqlTx {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
}

/** Fixed key of the transaction-scoped advisory lock: one client sync at a time (text: bigint-safe). */
export const ADVISORY_LOCK_KEY = '7302031204'

const REVOKED_KEYS = ['revoked-client-cards:v1', 'revoked-client-cards:admin:v1']

export async function tryAdvisoryLock(tx: SqlTx): Promise<boolean> {
  const [row] = await tx.query<{ locked: boolean }>('SELECT pg_try_advisory_xact_lock($1::bigint) AS locked', [ADVISORY_LOCK_KEY])
  return row?.locked === true
}

/** Blocks concurrent writes to "User" (sign-ups, profile edits, activation) until COMMIT/ROLLBACK. */
export async function lockUsers(tx: SqlTx, lockTimeout = '10s'): Promise<void> {
  if (!/^\d{1,3}s$/u.test(lockTimeout)) throw new Error('invalid lock timeout')
  await tx.query(`SET LOCAL lock_timeout = '${lockTimeout}'`)
  await tx.query('LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE')
}

const parseJson = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : v)

export async function readKv(tx: SqlTx, key: string): Promise<unknown> {
  const [row] = await tx.query<{ value: unknown }>('SELECT value FROM "KeyValueSetting" WHERE key = $1', [key])
  return row ? parseJson(row.value) : null
}

export async function writeKv(tx: SqlTx, key: string, value: unknown): Promise<void> {
  await tx.query(
    `INSERT INTO "KeyValueSetting" (key, value, "updatedAt") VALUES ($1, $2::jsonb, now() at time zone 'utc')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = EXCLUDED."updatedAt"`,
    [key, JSON.stringify(value)],
  )
}

/**
 * Current Pro state for the planner. erasureEmails: normalized e-mails erased under GDPR, read by
 * the marketing suppression module (the only code allowed to touch that list; read-only here).
 */
export async function loadProState(tx: SqlTx, erasureEmails: ReadonlySet<string>): Promise<ProState> {
  const users = await tx.query<ProUser>(`SELECT u.id, u.email, u.name, u.phone, u."cardNumber", u."platformRole", u."superAdmin",
      u."teamRole", u."companyId", u."mustChangePassword", u."cardRecoveryEmailHash", u."cardRecoveryPhoneHash",
      (SELECT count(*) FROM "Session" s WHERE s."userId" = u.id)::int AS sessions,
      coalesce((SELECT bool_or(t."acceptedAt" IS NOT NULL) FROM "InvitationToken" t WHERE t."userId" = u.id), false) AS "inviteAccepted",
      coalesce((SELECT bool_or(t.status = 'sent' AND t."acceptedAt" IS NULL AND t."expiresAt" > now())
        FROM "InvitationToken" t WHERE t."userId" = u.id), false) AS "inviteActive"
    FROM "User" u`)
  const companies = await tx.query<{ cardNumber: string | null }>('SELECT "cardNumber" FROM "Company" WHERE "cardNumber" IS NOT NULL')
  const revokedCards = new Set<string>()
  for (const row of await tx.query<{ key: string; value: unknown }>('SELECT key, value FROM "KeyValueSetting" WHERE key = ANY($1::text[])', [REVOKED_KEYS])) {
    const v = parseJson(row.value) as { active?: unknown; cards?: unknown } | null
    // An inactive batch registry may have no cards at all (lib/revoked-card-policy.ts accepts that).
    if (row.key === 'revoked-client-cards:v1' && v && typeof v === 'object' && v.active === false) continue
    if (!v || typeof v !== 'object' || !v.cards || typeof v.cards !== 'object') throw new Error(`unreadable registry ${row.key}`)
    for (const card of Object.keys(v.cards)) revokedCards.add(normalizeCardNumber(card))
  }
  return {
    users,
    companyCards: companies.map(c => c.cardNumber!).filter(Boolean),
    revokedCards,
    erasureEmails,
  }
}

export interface ApplyResult { created: string[]; phoneFilled: string[]; nameFixed: string[] }

/**
 * Inserts the planned dormant accounts and applies the guarded updates. Created rows get only
 * id, email, passwordHash (random, never disclosed), name, phone, cardNumber, platformRole,
 * mustChangePassword, createdAt and updatedAt; everything else keeps its column default
 * (no marketing consent, no bonus). Existing rows: phone only while still empty, name only while
 * still exactly the planned "before" value.
 */
export async function applyPlan(tx: SqlTx, plan: ClientPlan, ids: string[], passwordHash: string): Promise<ApplyResult> {
  const c = plan.creates
  if (ids.length !== c.length || new Set(ids).size !== ids.length) throw new Error('one unique id per created account is required')
  const ins = c.length ? await tx.query<{ id: string }>(`INSERT INTO "User" (id, email, "passwordHash", name, phone, "cardNumber", "platformRole",
        "mustChangePassword", "createdAt", "updatedAt")
      SELECT v.id, v.email, $6::text, v.name, v.phone, v.card, 'customer', true, now() at time zone 'utc', now() at time zone 'utc'
      FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) AS v(id, email, name, phone, card)
      RETURNING id`, [ids, c.map(r => r.email), c.map(r => r.name), c.map(r => r.phone), c.map(r => r.cardNumber), passwordHash]) : []
  if (ins.length !== c.length) throw new Error(`inserted ${ins.length} of ${c.length}`)
  const pf = plan.phoneFills
  const up = pf.length ? await tx.query<{ id: string }>(`UPDATE "User" u SET phone = v.phone, "updatedAt" = now() at time zone 'utc'
      FROM unnest($1::text[], $2::text[]) AS v(id, phone) WHERE u.id = v.id AND btrim(coalesce(u.phone, '')) = '' RETURNING u.id`,
  [pf.map(r => r.userId), pf.map(r => r.phone)]) : []
  if (up.length !== pf.length) throw new Error(`phone updated ${up.length} of ${pf.length}`)
  const nf = plan.nameFixes
  const un = nf.length ? await tx.query<{ id: string }>(`UPDATE "User" u SET name = v.name, "updatedAt" = now() at time zone 'utc'
      FROM unnest($1::text[], $2::text[], $3::text[]) AS v(id, name, expect) WHERE u.id = v.id AND u.name IS NOT DISTINCT FROM v.expect
      RETURNING u.id`, [nf.map(r => r.userId), nf.map(r => r.name), nf.map(r => r.expectName)]) : []
  if (un.length !== nf.length) throw new Error(`name updated ${un.length} of ${nf.length}`)
  return { created: ins.map(r => r.id), phoneFilled: up.map(r => r.id), nameFixed: un.map(r => r.id) }
}
