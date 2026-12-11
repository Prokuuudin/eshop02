import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'

vi.mock('server-only', () => ({}))
const admin = { id: 'broadcast-it-admin', email: 'broadcast-admin@example.invalid', platformRole: 'admin', mustChangePassword: false }
vi.mock('@/lib/server-auth', () => ({
  requireAdmin: vi.fn(async () => admin),
  requireAdminPermission: vi.fn(async () => admin),
}))
// SMTP is captured: no email leaves the test.
vi.mock('@/lib/mailer', () => ({ sendEmail: vi.fn(async () => undefined) }))

// Real SQL on an isolated database: who a broadcast goes to (lib/admin/broadcast-audience.ts),
// in the order segment → marketing basis → opt-out → one per address → limit 500, and the admin
// counters computed by the same rules. Synthetic addresses only.
const enabled = process.env.ALLOW_BROADCAST_AUDIENCE_DB_TESTS === 'isolated-postgres'
const suite = enabled ? describe : describe.skip

suite('broadcast audience (isolated Postgres)', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let sendEmail: typeof import('@/lib/mailer')['sendEmail']
  let broadcast: typeof import('@/app/api/admin/broadcast/route')['POST']
  let summaryGET: typeof import('@/app/api/admin/marketing-audience/route')['GET']
  let audienceLib: typeof import('@/lib/admin/broadcast-audience')
  let orderSeq = 0

  const legacyOrder = (email: string, extra: { total?: number; daysAgo?: number } = {}) => ({
    id: `BC-IT-${++orderSeq}`,
    createdAt: new Date(Date.now() - (extra.daysAgo ?? 400) * 24 * 60 * 60 * 1000),
    items: [], subtotal: extra.total ?? 20, tax: 0, delivery: 0, deliveryMethod: 'courier',
    // nopCommerce history: no provider, a nopCommerce payment method.
    paymentMethod: 'Payments.PaySera', paymentProvider: null as string | null,
    total: extra.total ?? 20, firstName: 'Test', lastName: 'Client', email, phone: '', address: '', city: '',
  })
  const proOrder = (email: string) => ({ ...legacyOrder(email, { daysAgo: 5 }), paymentMethod: 'bank', paymentProvider: 'manual' })
  const user = (email: string, marketingConsent: boolean) => ({
    id: `bc-it-user-${randomUUID()}`, email, passwordHash: 'x', name: 'Synthetic Person', platformRole: 'customer', marketingConsent,
  })
  const subscriber = (email: string) => ({ key: `newsletter:subscriber:${email}`, value: { subscribedAt: new Date().toISOString(), source: 'footer', textVersion: '2026-12-03' } })
  const pending = (email: string) => ({ key: `newsletter:pending:${email}`, value: { tokenHash: 'h', requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() } })
  const optOut = (email: string, source: 'admin' | 'self_service' | 'erasure') => ({ key: `marketing:optout:${email}`, value: { at: new Date().toISOString(), source } })

  async function reset(): Promise<void> {
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "Order", "KeyValueSetting", "AuditLog" CASCADE')
    await prisma.$executeRawUnsafe(`DELETE FROM "User" WHERE id <> '${admin.id}'`)
    vi.mocked(sendEmail).mockClear()
  }
  async function seed(data: {
    orders?: ReturnType<typeof legacyOrder>[]
    users?: ReturnType<typeof user>[]
    kv?: Array<{ key: string; value: object }>
  }): Promise<void> {
    if (data.orders?.length) await prisma.order.createMany({ data: data.orders })
    if (data.users?.length) await prisma.user.createMany({ data: data.users })
    if (data.kv?.length) await prisma.keyValueSetting.createMany({ data: data.kv })
  }
  const send = (audience: Record<string, unknown>) => broadcast(new NextRequest('https://shop.example.invalid/api/admin/broadcast', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ audience, subject: 'Offer for {first_name}', body: 'Synthetic text' }),
  }))
  const sentTo = () => vi.mocked(sendEmail).mock.calls.map(([to]) => String(to).trim().toLowerCase()).sort()
  const selected = async (audience: import('@/lib/admin/broadcast-audience').BroadcastAudience) =>
    (await audienceLib.getBroadcastRecipients(audience, 100_000)).map((r) => r.email).sort()
  const counts = () => audienceLib.getBroadcastAudienceCounts()
  const mail = (name: string) => `${name}@example.invalid`

  beforeAll(async () => {
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'broadcast audience integration tests')
    prisma = (await import('@/lib/prisma')).prisma
    sendEmail = (await import('@/lib/mailer')).sendEmail
    broadcast = (await import('@/app/api/admin/broadcast/route')).POST
    summaryGET = (await import('@/app/api/admin/marketing-audience/route')).GET
    audienceLib = await import('@/lib/admin/broadcast-audience')
    await prisma.user.upsert({
      where: { id: admin.id }, update: {},
      create: { id: admin.id, email: admin.email, passwordHash: 'x', platformRole: 'admin', mfaEnabled: true },
    })
  })
  beforeEach(reset)
  afterAll(async () => {
    if (!prisma) return
    await reset()
    await prisma.user.deleteMany({ where: { id: admin.id } })
    await prisma.$disconnect()
  })

  it('sends a segment with more than 500 addresses when fewer than 500 of them may receive it', async () => {
    const orders = Array.from({ length: 520 }, (_, i) => legacyOrder(mail(`seg-${i}`)))
    await seed({
      orders,
      users: [user(mail('seg-1'), true), user(mail('seg-5'), true)],
      kv: [subscriber(mail('seg-2')), subscriber(mail('seg-3')), pending(mail('seg-4')), optOut(mail('seg-5'), 'admin')],
    })
    expect((await counts()).all).toEqual({ candidates: 520, noBasis: 516, optedOut: 1, undeliverable: 0, eligible: 3 })

    const res = await send({})
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, sent: 3, failed: 0, skipped: 0 })
    expect(sentTo()).toEqual([mail('seg-1'), mail('seg-2'), mail('seg-3')])
    const audit = await prisma.auditLog.findFirst({ where: { action: 'broadcast.prepared' } })
    expect(audit?.after).toMatchObject({ audience: 'segment', segment: 'all', candidates: 520, recipients: 3, optedOut: 1, noConsent: 516 })
    expect(JSON.stringify(audit?.after)).not.toContain('@example.invalid')
  })

  it('applies the 500 limit to the final audience', { timeout: 120_000 }, async () => {
    const orders = Array.from({ length: 600 }, (_, i) => legacyOrder(mail(`cap-${String(i).padStart(3, '0')}`)))
    await seed({ orders, kv: orders.slice(0, 501).map((o) => subscriber(o.email)) })
    expect((await counts()).all.eligible).toBe(501)

    const over = await send({})
    expect(over.status).toBe(400)
    expect(await over.json()).toMatchObject({ error: 'too_many_recipients', max: 500, eligible: 501 })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(await prisma.auditLog.count()).toBe(0)

    // One of them unsubscribes: 500 left, exactly at the limit.
    await seed({ kv: [optOut(orders[0].email, 'self_service')] })
    const atLimit = await send({})
    expect(atLimit.status).toBe(200)
    expect((await atLimit.json()).sent).toBe(500)
    expect(sentTo()).not.toContain(orders[0].email)
  })

  it('reaches a confirmed subscriber without an account or orders, without creating an account', async () => {
    await seed({
      orders: [proOrder(mail('buyer'))],
      users: [user(mail('member'), false)],
      kv: [subscriber(mail('guest')), subscriber(mail('member'))],
    })
    const usersBefore = await prisma.user.count()

    const c = await counts()
    expect(c.subscribers_no_account).toMatchObject({ candidates: 1, eligible: 1 })
    expect(c.marketing_all).toMatchObject({ candidates: 2, eligible: 2 })
    expect(c.all).toMatchObject({ candidates: 1, eligible: 0 })

    const res = await send({ list: 'subscribers_no_account' })
    expect(res.status).toBe(200)
    expect(sentTo()).toEqual([mail('guest')])

    vi.mocked(sendEmail).mockClear()
    expect((await send({ list: 'marketing_all' })).status).toBe(200)
    expect(sentTo()).toEqual([mail('guest'), mail('member')])
    expect(await prisma.user.count()).toBe(usersBefore)
    expect(await prisma.user.findFirst({ where: { email: { equals: mail('guest'), mode: 'insensitive' } } })).toBeNull()
  })

  it('never treats an unconfirmed double opt-in request as a basis', async () => {
    await seed({
      orders: [proOrder(mail('pending-buyer'))],
      users: [user(mail('pending-buyer'), false)],
      kv: [pending(mail('pending-buyer')), pending(mail('pending-guest'))],
    })
    const c = await counts()
    for (const key of audienceLib.BROADCAST_AUDIENCE_KEYS) expect(c[key].eligible).toBe(0)
    expect(c.all.noBasis).toBe(1)

    for (const audience of [{}, { list: 'marketing_all' }, { list: 'subscribers_no_account' }]) {
      const res = await send(audience)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('no_recipients')
    }
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('excludes every opt-out source, whatever the basis', async () => {
    await seed({
      orders: [proOrder(mail('self')), proOrder(mail('blocked')), proOrder(mail('kept'))],
      users: [user(mail('self'), true), user(mail('blocked'), true), user(mail('kept'), true)],
      kv: [
        subscriber(mail('erased')), optOut(mail('erased'), 'erasure'),
        optOut(mail('self'), 'self_service'), optOut(mail('blocked'), 'admin'),
      ],
    })
    const c = await counts()
    expect(c.marketing_all).toMatchObject({ candidates: 4, optedOut: 3, eligible: 1 })
    expect(c.subscribers_no_account).toMatchObject({ candidates: 1, optedOut: 1, eligible: 0 })
    expect((await send({ list: 'marketing_all' })).status).toBe(200)
    expect(sentTo()).toEqual([mail('kept')])
  })

  it('sends only to hand-picked addresses that the list rules still select, and lists them for picking', async () => {
    await seed({
      orders: [proOrder(mail('buyer'))],
      users: [user(mail('member'), true), user(mail('nobasis'), false), user('picked@client.local', true)],
      kv: [subscriber(mail('guest')), subscriber(mail('gone')), optOut(mail('gone'), 'self_service'), pending(mail('waiting'))],
    })
    const listed = await audienceLib.getBroadcastRecipients({ list: 'marketing_all' }, 100)
    expect(listed.map((r) => [r.email, r.hasAccount])).toEqual([[mail('guest'), false], [mail('member'), true]])

    const picked = [' Guest@Example.invalid ', mail('gone'), mail('nobasis'), mail('waiting'), mail('buyer'), 'picked@client.local', mail('stranger')]
    expect(await selected({ list: 'marketing_all', emails: picked })).toEqual([mail('guest')])

    const res = await send({ list: 'marketing_all', emails: picked })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ sent: 1, notEligible: 6 })
    expect(sentTo()).toEqual([mail('guest')])
    const audit = await prisma.auditLog.findFirst({ where: { action: 'broadcast.prepared' } })
    expect(audit?.after).toMatchObject({ audience: 'list', list: 'marketing_all', selection: 'manual', selected: 7, recipients: 1, notEligible: 6 })
    expect(JSON.stringify(audit?.after)).not.toContain('@example.invalid')
  })

  it('finds the accounts whose address has a confirmed newsletter sign-up (never a pending request)', async () => {
    const member = user(' Member@Example.invalid', false)
    const waiting = user(mail('waiting'), false)
    const other = user(mail('other'), true)
    await seed({ users: [member, waiting, other], kv: [subscriber(mail('member')), pending(mail('waiting'))] })
    const { newsletterSubscriberUserIds } = await import('@/lib/marketing-suppression')
    expect(await newsletterSubscriberUserIds(prisma)).toEqual([member.id])
    expect(await newsletterSubscriberUserIds(prisma, [waiting.id, other.id])).toEqual([])
    expect(await newsletterSubscriberUserIds(prisma, [member.id, other.id])).toEqual([member.id])
  })

  it('sends one email per address when bases and records overlap', async () => {
    await seed({
      orders: [legacyOrder(' DUP@Example.invalid '), proOrder(mail('dup')), legacyOrder(mail('solo'))],
      users: [user('Dup@Example.invalid', true), user(mail('dup'), false)],
      kv: [subscriber(mail('dup')), subscriber(mail('solo'))],
    })
    const c = await counts()
    expect(c.all).toMatchObject({ candidates: 2, eligible: 2 })
    expect(c.marketing_all).toMatchObject({ candidates: 2, eligible: 2 })

    for (const audience of [{}, { list: 'marketing_all' }]) {
      vi.mocked(sendEmail).mockClear()
      expect((await send(audience)).status).toBe(200)
      expect(sentTo()).toEqual([mail('dup'), mail('solo')])
    }
  })

  it('reads consent and opt-out as the send-time check does', async () => {
    await seed({
      orders: [proOrder(mail('spaced')), proOrder(mail('upper'))],
      // The send-time check matches the stored address case-insensitively, without trimming.
      users: [user(` ${mail('spaced')} `, true), user(mail('upper'), true)],
      kv: [{ key: `marketing:optout:${mail('UPPER')}`, value: { source: 'admin' } }],
    })
    const c = await counts()
    expect(c.all).toMatchObject({ candidates: 2, noBasis: 1, optedOut: 1, eligible: 0 })
    expect((await send({})).status).toBe(400)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('shows the admin the counts the send selects by', async () => {
    await seed({
      orders: [
        legacyOrder(mail('vip'), { total: 900 }), proOrder(mail('vip')),
        ...Array.from({ length: 4 }, () => legacyOrder(mail('regular'), { daysAgo: 30 })),
        legacyOrder(mail('old'), { daysAgo: 900 }), proOrder(mail('new')), legacyOrder('x@client.local'),
        legacyOrder(mail('noconsent')),
      ],
      users: [user(mail('vip'), true), user(mail('regular'), true), user(mail('new'), false), user('x@client.local', true)],
      kv: [subscriber(mail('old')), subscriber(mail('guest')), pending(mail('new')), subscriber(mail('gone')), optOut(mail('gone'), 'self_service')],
    })
    const c = await counts()
    const audiences: Record<string, import('@/lib/admin/broadcast-audience').BroadcastAudience> = {
      all: {}, vip: { segment: 'vip' }, regular: { segment: 'regular' }, new: { segment: 'new' }, inactive: { segment: 'inactive' },
      marketing_all: { list: 'marketing_all' }, subscribers_no_account: { list: 'subscribers_no_account' },
    }
    for (const [key, audience] of Object.entries(audiences)) {
      const count = c[key as keyof typeof c]
      expect((await selected(audience)).length, key).toBe(count.eligible)
      expect(count.candidates, key).toBe(count.noBasis + count.optedOut + count.undeliverable + count.eligible)
    }
    expect(await selected({ list: 'marketing_all' })).toEqual([mail('guest'), mail('old'), mail('regular'), mail('vip')])
    expect(c.all).toMatchObject({ candidates: 6, undeliverable: 1, eligible: 3 })

    const res = await summaryGET()
    const summary = await res.json()
    expect(summary).toMatchObject({
      reachableTotal: c.marketing_all.eligible,
      subscribersWithoutAccount: c.subscribers_no_account.eligible,
      excludedByOptOut: c.marketing_all.optedOut,
      accountsWithConsent: 2,
      subscribers: 2,
      pendingConfirmations: 1,
      audiences: c,
    })

    expect((await send({ list: 'marketing_all' })).status).toBe(200)
    expect(sentTo()).toEqual(await selected({ list: 'marketing_all' }))
  })
})
