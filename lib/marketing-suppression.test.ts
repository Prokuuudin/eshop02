import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { Prisma } from '@/generated/prisma/client'

// In-memory KeyValueSetting: the suppression list is plain rows keyed by normalized email.
type TestUser = { id: string; email: string; marketingConsent: boolean; marketingConsentAt: Date | null }
const h = vi.hoisted(() => ({
  kv: new Map<string, unknown>(),
  users: new Map<string, TestUser>(),
  failReads: false,
  sendEmail: vi.fn(),
  sendCampaignEmailOnce: vi.fn(),
  audit: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/observability', () => ({ logOperationalEvent: vi.fn(), logApiError: vi.fn() }))
vi.mock('@/lib/mailer', () => ({ sendEmail: h.sendEmail, sendCampaignEmailOnce: h.sendCampaignEmailOnce }))
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: h.audit }))
vi.mock('@/lib/prisma', () => {
  type Where = { key: string | { in: string[] } }
  const read = () => { if (h.failReads) throw new Error('db unavailable') }
  const keyValueSetting = {
    findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
      read()
      return h.kv.has(where.key) ? { key: where.key, value: h.kv.get(where.key) } : null
    }),
    findMany: vi.fn(async ({ where }: { where: Where }) => {
      read()
      const keys = typeof where.key === 'string' ? [where.key] : where.key.in
      return keys.filter((key) => h.kv.has(key)).map((key) => ({ key, value: h.kv.get(key) }))
    }),
    upsert: vi.fn(async ({ where, create }: { where: { key: string }; create: { key: string; value: unknown } }) => {
      if (!h.kv.has(where.key)) h.kv.set(create.key, create.value)
      return { key: where.key, value: h.kv.get(where.key) }
    }),
    deleteMany: vi.fn(async ({ where }: { where: { key: string } }) => {
      const had = h.kv.delete(where.key)
      return { count: had ? 1 : 0 }
    }),
  }
  type EmailWhere = { email?: { equals: string }; marketingConsent?: boolean; OR?: Array<{ email: { equals: string } }> }
  // Like Postgres ILIKE-equals: case-insensitive, no trimming.
  const lower = (value: string) => value.toLowerCase()
  const matches = (u: TestUser, where: EmailWhere) =>
    (where.marketingConsent === undefined || u.marketingConsent === where.marketingConsent)
    && (!where.email || lower(u.email) === lower(where.email.equals))
    && (!where.OR || where.OR.some((item) => lower(u.email) === lower(item.email.equals)))
  const user = {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => h.users.get(where.id) ?? null),
    findFirst: vi.fn(async ({ where }: { where: EmailWhere }) => [...h.users.values()].find((u) => matches(u, where)) ?? null),
    findMany: vi.fn(async ({ where }: { where: EmailWhere }) => [...h.users.values()].filter((u) => matches(u, where))),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<TestUser> }) => {
      const u = h.users.get(where.id)!
      Object.assign(u, data)
      return u
    }),
    updateMany: vi.fn(async ({ where, data }: { where: EmailWhere; data: Partial<TestUser> }) => {
      const hit = [...h.users.values()].filter((u) => matches(u, where))
      hit.forEach((u) => Object.assign(u, data))
      return { count: hit.length }
    }),
  }
  return { prisma: { keyValueSetting, user } }
})

import { prisma } from '@/lib/prisma'
import {
  addMarketingSuppression,
  carryMarketingSuppression,
  erasureSuppressedEmails,
  getMarketingSuppressions,
  isMarketingSuppressed,
  marketingSuppressionKey,
  removeMarketingSuppression,
  sendMarketingCampaignOnce,
  sendMarketingEmail,
  suppressedUserIds,
  newsletterSubscriberUserIds,
} from '@/lib/marketing-suppression'
import {
  getMarketingConsentedSet,
  getMarketingConsentState,
  getMarketingOptedOutSet,
  grantMarketingConsent,
  unsubscribeFromMarketing,
  withdrawMarketingConsent,
} from '@/lib/newsletter-store'
import { addInvitationSuppression } from '@/lib/invitation-suppression'

const db = prisma as unknown as Parameters<typeof addMarketingSuppression>[0]

beforeEach(() => {
  h.kv.clear()
  h.users.clear()
  h.audit.mockReset()
  h.failReads = false
  h.sendEmail.mockReset()
  h.sendEmail.mockResolvedValue(undefined)
  h.sendCampaignEmailOnce.mockReset()
  h.sendCampaignEmailOnce.mockResolvedValue('smtp_accepted')
})

describe('suppression list keyed by normalized email', () => {
  it('treats case and surrounding spaces as the same person (several accounts, one address)', async () => {
    await addMarketingSuppression(db, { email: ' Anna@Example.LV ', source: 'admin', setByUserId: 'admin-1', setByName: 'Admin', reason: 'asked by phone' })
    expect(marketingSuppressionKey('anna@example.lv')).toBe('marketing:optout:anna@example.lv')
    expect(await isMarketingSuppressed('ANNA@example.lv')).toBe(true)
    expect(await isMarketingSuppressed('anna@example.lv')).toBe(true)
    const entry = (await getMarketingSuppressions(['Anna@example.lv'])).get('anna@example.lv')
    expect(entry).toMatchObject({ source: 'admin', setByUserId: 'admin-1', setByName: 'Admin', reason: 'asked by phone' })
    expect(Date.parse(entry!.optedOutAt)).not.toBeNaN()
  })

  it('keeps the first entry: a later self-service click never downgrades an admin block', async () => {
    expect(await addMarketingSuppression(db, { email: 'a@x.lv', source: 'admin', setByName: 'Admin', reason: 'documented' })).toEqual({ created: true })
    await unsubscribeFromMarketing('A@X.lv')
    expect((await getMarketingSuppressions(['a@x.lv'])).get('a@x.lv')).toMatchObject({ source: 'admin', reason: 'documented' })
    expect(await addMarketingSuppression(db, { email: 'a@x.lv', source: 'admin' })).toEqual({ created: false })
  })

  it('reads rows written before this change ({ email, optedOutAt }) as a self-service opt-out', async () => {
    h.kv.set('marketing:optout:old@x.lv', { email: 'old@x.lv', optedOutAt: '2026-10-01T00:00:00.000Z' })
    expect((await getMarketingSuppressions(['old@x.lv'])).get('old@x.lv')).toMatchObject({ source: 'self_service', optedOutAt: '2026-10-01T00:00:00.000Z', reason: null })
    expect(await getMarketingOptedOutSet(['OLD@x.lv'])).toEqual(new Set(['old@x.lv']))
  })

  it('removes an entry and reports what was removed', async () => {
    await addMarketingSuppression(db, { email: 'b@x.lv', source: 'admin' })
    expect(await removeMarketingSuppression(db, 'B@x.lv')).toMatchObject({ email: 'b@x.lv', source: 'admin' })
    expect(await isMarketingSuppressed('b@x.lv')).toBe(false)
    expect(await removeMarketingSuppression(db, 'b@x.lv')).toBeNull()
  })

  it('carries the block to a changed address and keeps the old one blocked', async () => {
    await addMarketingSuppression(db, { email: 'old@x.lv', source: 'admin', setByName: 'Admin', reason: 'r' })
    expect(await carryMarketingSuppression(db, 'old@x.lv', 'New@X.lv')).toBe(true)
    expect(await isMarketingSuppressed('new@x.lv')).toBe(true)
    expect(await isMarketingSuppressed('old@x.lv')).toBe(true)
    expect(await carryMarketingSuppression(db, 'free@x.lv', 'other@x.lv')).toBe(false)
    expect(await isMarketingSuppressed('other@x.lv')).toBe(false)
  })
})

describe('sendMarketingEmail — the check runs right before SMTP', () => {
  it('sends to a client without a block', async () => {
    expect(await sendMarketingEmail('c@x.lv', 'S', '<p>h</p>', { category: 'invitation' })).toBe('sent')
    expect(h.sendEmail).toHaveBeenCalledWith('c@x.lv', 'S', '<p>h</p>', undefined)
  })

  it('stops an email planned before the block was set (queued, resumed or retried)', async () => {
    const planned = ['q1@x.lv', 'Q2@x.lv', 'q3@x.lv']
    await addMarketingSuppression(db, { email: 'q2@x.lv', source: 'admin' })
    const outcomes = []
    for (const to of planned) outcomes.push(await sendMarketingEmail(to, 'S', 'H', { category: 'card_rules_campaign' }))
    expect(outcomes).toEqual(['sent', 'suppressed', 'sent'])
    expect(h.sendEmail.mock.calls.map((call) => call[0])).toEqual(['q1@x.lv', 'q3@x.lv'])
    // A retry of the same email later is refused again.
    expect(await sendMarketingEmail('q2@x.lv', 'S', 'H', { category: 'card_rules_campaign' })).toBe('suppressed')
    expect(h.sendEmail).toHaveBeenCalledTimes(2)
  })

  it('stops an invitation-only opt-out immediately before SMTP without blocking other mailings', async () => {
    await addInvitationSuppression(db, { userId: 'u-opted-out', source: 'client_link' })
    expect(await sendMarketingEmail('client@x.lv', 'S', 'H', { category: 'invitation', userId: 'u-opted-out' })).toBe('invitation_suppressed')
    expect(h.sendEmail).not.toHaveBeenCalled()

    expect(await sendMarketingEmail('client@x.lv', 'S', 'H', { category: 'broadcast', userId: 'u-opted-out' })).toBe('sent')
    expect(h.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('keeps the full mailing block as the priority when both restrictions exist', async () => {
    await addMarketingSuppression(db, { email: 'both@x.lv', source: 'admin' })
    await addInvitationSuppression(db, { userId: 'u-both', source: 'admin' })
    expect(await sendMarketingEmail('both@x.lv', 'S', 'H', { category: 'invitation', userId: 'u-both' })).toBe('suppressed')
    expect(h.sendEmail).not.toHaveBeenCalled()
  })

  it('fails closed: when the list cannot be read, nothing is sent', async () => {
    h.failReads = true
    await expect(sendMarketingEmail('c@x.lv', 'S', 'H', { category: 'broadcast' })).rejects.toThrow('db unavailable')
    expect(h.sendEmail).not.toHaveBeenCalled()
  })

  it('refuses several recipients in one marketing email', async () => {
    await addMarketingSuppression(db, { email: 'blocked@x.lv', source: 'admin' })
    await expect(sendMarketingEmail('ok@x.lv,blocked@x.lv', 'S', 'H', { category: 'broadcast' })).rejects.toThrow('marketing_email_single_recipient_required')
    await expect(sendMarketingEmail('ok@x.lv;blocked@x.lv', 'S', 'H', { category: 'broadcast' })).rejects.toThrow()
    expect(h.sendEmail).not.toHaveBeenCalled()
  })

  it('passes options (List-Unsubscribe, attachments) through unchanged', async () => {
    await sendMarketingEmail('c@x.lv', 'S', 'H', { category: 'broadcast' }, { listUnsubscribeUrl: 'https://shop.test/u' })
    expect(h.sendEmail).toHaveBeenCalledWith('c@x.lv', 'S', 'H', { listUnsubscribeUrl: 'https://shop.test/u' })
  })
})

describe('sendMarketingCampaignOnce — ownership is confirmed right before the one SMTP call', () => {
  it('checks ownership after the suppression gate and before the transport', async () => {
    const order: string[] = []
    h.sendCampaignEmailOnce.mockImplementationOnce(async () => { order.push('smtp'); return 'smtp_accepted' })
    const outcome = await sendMarketingCampaignOnce('c@x.lv', 'S', 'H', { category: 'broadcast' }, { correlationId: 'c1' },
      async () => { order.push('check') })
    expect(outcome).toBe('smtp_accepted')
    expect(order).toEqual(['check', 'smtp'])
  })

  it('does not call the transport when ownership is lost', async () => {
    await expect(sendMarketingCampaignOnce('c@x.lv', 'S', 'H', { category: 'broadcast' }, { correlationId: 'c2' },
      async () => { throw new Error('mail_send_ownership_lost') })).rejects.toThrow('mail_send_ownership_lost')
    expect(h.sendCampaignEmailOnce).not.toHaveBeenCalled()
  })

  it('an excluded recipient needs no ownership check and gets no SMTP call', async () => {
    await addMarketingSuppression(db, { email: 'gone@x.lv', source: 'admin' })
    const check = vi.fn(async () => undefined)
    expect(await sendMarketingCampaignOnce('gone@x.lv', 'S', 'H', { category: 'broadcast' }, { correlationId: 'c3' }, check)).toBe('suppressed')
    expect(check).not.toHaveBeenCalled()
    expect(h.sendCampaignEmailOnce).not.toHaveBeenCalled()
  })
})

describe('suppressedUserIds on real SQL (PGlite)', () => {
  let pg: PGlite
  const sqlDb = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = Prisma.sql(strings, ...values)
      return pg.query(query.text, query.values as unknown[]).then((result) => result.rows)
    },
  } as unknown as Parameters<typeof suppressedUserIds>[0]

  beforeEach(async () => {
    pg = new PGlite()
    await pg.exec(`
      CREATE TABLE "User" (id text PRIMARY KEY, email text NOT NULL UNIQUE);
      CREATE TABLE "KeyValueSetting" (key text PRIMARY KEY, value jsonb NOT NULL);
      INSERT INTO "User" VALUES ('u1','Anna@Example.lv'), ('u2','anna@example.lv '), ('u3','other@example.lv');
      INSERT INTO "KeyValueSetting" VALUES ('marketing:optout:anna@example.lv', '{"source":"admin"}');
    `)
  })
  afterEach(async () => { await pg.close() })

  it('matches every account whose email normalizes to a blocked address', async () => {
    expect((await suppressedUserIds(sqlDb)).sort()).toEqual(['u1', 'u2'])
    expect(await suppressedUserIds(sqlDb, ['u2', 'u3'])).toEqual(['u2'])
    expect(await suppressedUserIds(sqlDb, [])).toEqual([])
  })

  it('erasureSuppressedEmails lists only erasure-sourced addresses, normalized', async () => {
    await pg.query(`INSERT INTO "KeyValueSetting" VALUES ($1, '{"source":"erasure"}'), ($2, '{"source":"unsubscribe"}')`,
      [marketingSuppressionKey('Gone@Example.lv'), marketingSuppressionKey('left@example.lv')])
    const query = <T,>(sql: string, params?: unknown[]) => pg.query(sql, params).then(r => r.rows as T[])
    expect([...(await erasureSuppressedEmails(query))]).toEqual(['gone@example.lv'])
  })

  it('a re-imported (deleted and recreated) client with the same address is still blocked', async () => {
    await pg.exec(`DELETE FROM "User" WHERE id IN ('u1','u2'); INSERT INTO "User" VALUES ('u9','ANNA@EXAMPLE.LV');`)
    expect(await suppressedUserIds(sqlDb, ['u9', 'u3'])).toEqual(['u9'])
  })

  it('newsletterSubscriberUserIds: accounts whose address has a confirmed sign-up, never a pending request', async () => {
    await pg.exec(`
      INSERT INTO "User" VALUES ('u4','waiting@example.lv');
      INSERT INTO "KeyValueSetting" VALUES ('newsletter:subscriber:other@example.lv', '{"source":"footer"}'),
        ('newsletter:pending:waiting@example.lv', '{"tokenHash":"h"}');
    `)
    expect(await newsletterSubscriberUserIds(sqlDb)).toEqual(['u3'])
    expect(await newsletterSubscriberUserIds(sqlDb, ['u1', 'u4'])).toEqual([])
    expect(await newsletterSubscriberUserIds(sqlDb, ['u3', 'u4'])).toEqual(['u3'])
    expect(await newsletterSubscriberUserIds(sqlDb, [])).toEqual([])
    await pg.exec(`INSERT INTO "KeyValueSetting" VALUES ('newsletter:subscriber:anna@example.lv', '{}')`)
    expect((await newsletterSubscriberUserIds(sqlDb)).sort()).toEqual(['u1', 'u2', 'u3'])
  })
})

describe('marketing consent — one state across account, unsubscribe link, newsletter and send', () => {
  const tx = prisma as unknown as Parameters<typeof grantMarketingConsent>[0]
  const audit = { request: {} as never, actor: { id: 'u1', email: 'anna@x.lv' } as never, source: 'account' as const }
  const addUser = (id: string, email: string, marketingConsent = false) =>
    h.users.set(id, { id, email, marketingConsent, marketingConsentAt: marketingConsent ? new Date() : null })

  it('grants consent, audits it with the text version and leaves no opt-out', async () => {
    addUser('u1', 'Anna@X.lv')
    expect(await grantMarketingConsent(tx, { id: 'u1', email: 'Anna@X.lv' }, audit)).toEqual({ liftedOptOut: false, blockedBy: null })
    expect(h.users.get('u1')).toMatchObject({ marketingConsent: true, marketingConsentAt: expect.any(Date) })
    expect(h.audit.mock.calls[0]?.[3]).toMatchObject({ action: 'marketing_consent.granted', entityId: 'u1', after: { source: 'account', textVersion: expect.any(String) } })
    expect(await getMarketingConsentState(tx, 'u1')).toEqual({ consent: true, optOut: null })
  })

  it('consent given again lifts only the client\'s own unsubscribe', async () => {
    addUser('u1', 'anna@x.lv')
    await unsubscribeFromMarketing('anna@x.lv')
    expect(await grantMarketingConsent(tx, { id: 'u1', email: 'anna@x.lv' }, audit)).toEqual({ liftedOptOut: true, blockedBy: null })
    expect(await isMarketingSuppressed('anna@x.lv')).toBe(false)
  })

  it('an admin block is never lifted by the client and consent is not recorded under it', async () => {
    addUser('u1', 'anna@x.lv')
    await addMarketingSuppression(db, { email: 'anna@x.lv', source: 'admin', reason: 'complaint' })
    expect(await grantMarketingConsent(tx, { id: 'u1', email: 'anna@x.lv' }, { ...audit, source: 'activation' })).toEqual({ liftedOptOut: false, blockedBy: 'admin' })
    expect(h.users.get('u1')?.marketingConsent).toBe(false)
    expect(h.audit).not.toHaveBeenCalled()
    expect(await isMarketingSuppressed('anna@x.lv')).toBe(true)
    expect(await getMarketingConsentState(tx, 'u1')).toEqual({ consent: false, optOut: 'admin' })
    expect(await sendMarketingEmail('anna@x.lv', 'S', 'H', { category: 'admin_notification', userId: 'u1', consent: 'user' })).toBe('suppressed')
  })

  it('the unsubscribe link withdraws the consent of every account with that address', async () => {
    addUser('u1', 'Anna@X.lv', true)
    addUser('u2', 'ANNA@x.lv', true)
    addUser('u3', 'other@x.lv', true)
    await unsubscribeFromMarketing('ANNA@x.lv')
    expect([...h.users.values()].map((u) => [u.id, u.marketingConsent])).toEqual([['u1', false], ['u2', false], ['u3', true]])
  })

  it('withdrawing in the account covers every account with the address and the newsletter sign-up', async () => {
    addUser('u1', 'anna@x.lv', true)
    addUser('u2', 'Anna@X.lv', true)
    h.kv.set('newsletter:subscriber:anna@x.lv', { email: 'anna@x.lv' })
    expect(await getMarketingConsentedSet(['Anna@x.lv'])).toEqual(new Set(['anna@x.lv']))
    await withdrawMarketingConsent(tx, { id: 'u1', email: 'anna@x.lv' }, audit)
    expect(h.users.get('u1')).toMatchObject({ marketingConsent: false, marketingConsentAt: null })
    expect(h.users.get('u2')).toMatchObject({ marketingConsent: false, marketingConsentAt: null })
    expect(h.kv.has('newsletter:subscriber:anna@x.lv')).toBe(false)
    expect(await getMarketingConsentedSet(['anna@x.lv'])).toEqual(new Set())
    expect(h.audit.mock.calls[0]?.[3]).toMatchObject({ action: 'marketing_consent.withdrawn', after: { otherAccountsWithdrawn: 1, newsletterSignupRemoved: true } })
  })

  it('broadcast consent: account consent or a newsletter sign-up', async () => {
    addUser('u1', 'consented@x.lv', true)
    addUser('u2', 'silent@x.lv', false)
    h.kv.set('newsletter:subscriber:guest@x.lv', { email: 'guest@x.lv' })
    expect(await getMarketingConsentedSet(['consented@x.lv', 'silent@x.lv', 'Guest@x.lv', 'nobody@x.lv'])).toEqual(new Set(['consented@x.lv', 'guest@x.lv']))
  })

  it('sendMarketingEmail re-reads consent right before SMTP', async () => {
    addUser('u1', 'anna@x.lv', true)
    expect(await sendMarketingEmail('anna@x.lv', 'S', 'H', { category: 'admin_notification', userId: 'u1', consent: 'user' })).toBe('sent')
    h.users.get('u1')!.marketingConsent = false
    expect(await sendMarketingEmail('anna@x.lv', 'S', 'H', { category: 'admin_notification', userId: 'u1', consent: 'user' })).toBe('no_consent')
    // The address must still belong to the consenting user.
    h.users.get('u1')!.marketingConsent = true
    expect(await sendMarketingEmail('someone@x.lv', 'S', 'H', { category: 'admin_notification', userId: 'u1', consent: 'user' })).toBe('no_consent')
    expect(await sendMarketingEmail('guest@x.lv', 'S', 'H', { category: 'broadcast', consent: 'user_or_newsletter' })).toBe('no_consent')
    h.kv.set('newsletter:subscriber:guest@x.lv', { email: 'guest@x.lv' })
    expect(await sendMarketingEmail('Guest@x.lv', 'S', 'H', { category: 'broadcast', consent: 'user_or_newsletter' })).toBe('sent')
    expect(h.sendEmail).toHaveBeenCalledTimes(2)
  })

  it('without a consent requirement the behaviour of other senders is unchanged', async () => {
    expect(await sendMarketingEmail('c@x.lv', 'S', 'H', { category: 'product_news', userId: 'nobody' })).toBe('sent')
  })
})
