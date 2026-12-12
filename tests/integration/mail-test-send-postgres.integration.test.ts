import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'

vi.mock('server-only', () => ({}))

// Stage 5c test letters through the real /api/admin/mailings/test and allowlist routes on real
// PostgreSQL: the allowlist, the journal (MailSend kind=test), replay, limits, the guard after an
// unknown SMTP outcome and the absence of side effects on drafts, consents and account cards.
// SMTP is a mock (no letter leaves the test); every person and address is synthetic. Run:
//   ALLOW_MAIL_DRAFT_DB_TESTS=isolated-postgres DATABASE_URL=postgresql://…@127.0.0.1:…/… \
//     npx vitest run --config vitest.integration.config.ts tests/integration/mail-test-send-postgres.integration.test.ts
const suite = process.env.ALLOW_MAIL_DRAFT_DB_TESTS === 'isolated-postgres' ? describe : describe.skip

const { sendEmailMock, auth, revoke } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(),
  auth: { user: null as Record<string, unknown> | null },
  revoke: { onCall: 0, calls: 0 },
}))
vi.mock('@/lib/mailer', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/mailer')>(), sendCampaignEmailOnce: sendEmailMock }))
vi.mock('@/lib/server-auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/server-auth')>(),
  requireAdminPermission: vi.fn(async () => auth.user),
}))
vi.mock('@/lib/site-url', () => ({ getSiteUrl: vi.fn(() => 'https://shop.test') }))
// Lets a test revoke the address between the request check and the check right before SMTP.
vi.mock('@/lib/mailings/test-addresses', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/mailings/test-addresses')>()
  return {
    ...real,
    activeTestAddress: vi.fn(async (id: string, operatorId: string) => {
      revoke.calls += 1
      return revoke.onCall && revoke.calls >= revoke.onCall ? null : real.activeTestAddress(id, operatorId)
    }),
  }
})

const text = (value: string) => ({ version: 1, blocks: [{ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: value }] }] }] })
const emptyCard = { title: '', message: '', link: '', image: '' }
const marketing = (subject = 'Synthetic offer {first_name}') => ({
  version: 1, subject, document: { ...text('Hello {first_name}'), preheader: '<{first_name}> {last_name} & {email}' },
  type: 'promo', card: emptyCard,
})
const service = () => ({ version: 1, subject: 'Synthetic notice', document: text('Order update'), type: 'info', card: { ...emptyCard, title: 'Card', message: 'Card text' } })

suite('test letters on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let testRoute: typeof import('@/app/api/admin/mailings/test/route')
  let addressesRoute: typeof import('@/app/api/admin/mailings/test-addresses/route')
  let addressRoute: typeof import('@/app/api/admin/mailings/test-addresses/[id]/route')
  let drafts: typeof import('@/lib/mailings/draft-store')
  const tag = randomUUID().slice(0, 8)
  const operatorId = `mail-test-op-${tag}`
  const otherId = `mail-test-other-${tag}`
  const managerId = `mail-test-manager-${tag}`
  const clientId = `mail-test-client-${tag}`
  const address = `operator-${tag}@example.test`
  const user = (id: string, patch: Record<string, unknown> = {}) => ({ id, email: `${id}@example.test`, name: `Synthetic ${id}`, platformRole: 'admin', approvalRequired: false, auditLoggingEnabled: true, ...patch })
  let addressId = ''
  let otherAddressId = ''

  const post = (body: Record<string, unknown>, key: string = randomUUID()) => testRoute.POST(new NextRequest('http://localhost/api/admin/mailings/test', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'idempotency-key': key },
  }))
  const allow = (body: Record<string, unknown>) => addressesRoute.POST(new NextRequest('http://localhost/api/admin/mailings/test-addresses', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }))
  const tests = () => prisma.mailSend.findMany({ where: { actorId: operatorId }, include: { deliveries: true } })

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'mail test send integration tests')
    if (!['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname)) throw new Error('Requires isolated loopback PostgreSQL')
    ;({ prisma } = await import('@/lib/prisma'))
    testRoute = await import('@/app/api/admin/mailings/test/route')
    addressesRoute = await import('@/app/api/admin/mailings/test-addresses/route')
    addressRoute = await import('@/app/api/admin/mailings/test-addresses/[id]/route')
    drafts = await import('@/lib/mailings/draft-store')
    for (const id of [operatorId, otherId, managerId]) {
      await prisma.user.create({ data: { id, email: `${id}@example.test`, passwordHash: '$2b$12$synthetic', name: `Synthetic ${id}`, platformRole: 'admin', updatedAt: new Date() } })
    }
    await prisma.user.create({ data: {
      id: clientId, email: `${clientId}@example.test`, passwordHash: '$2b$12$synthetic', name: 'Synthetic Client', updatedAt: new Date(),
      marketingConsent: true, notificationsSubscribed: true, notificationChannel: 'both',
    } })
    auth.user = user(managerId)
    const created = await allow({ operatorId, address: `  ${address.toUpperCase()} `, label: 'Gmail' })
    expect(created.status).toBe(201)
    addressId = (await created.json()).id
    const other = await allow({ operatorId: otherId, address: `other-${tag}@example.test`, label: 'Outlook' })
    otherAddressId = (await other.json()).id
  })

  beforeEach(() => {
    auth.user = user(operatorId)
    revoke.onCall = 0
    revoke.calls = 0
    sendEmailMock.mockReset()
    sendEmailMock.mockResolvedValue('smtp_accepted')
  })

  afterEach(async () => {
    await prisma.mailDeliveryAttempt.deleteMany({ where: { delivery: { send: { actorId: operatorId } } } })
    await prisma.mailDelivery.deleteMany({ where: { send: { actorId: operatorId } } })
    await prisma.mailSendAsset.deleteMany({ where: { send: { actorId: operatorId } } })
    await prisma.mailSend.deleteMany({ where: { actorId: operatorId } })
    await prisma.mailDraft.deleteMany({ where: { createdById: operatorId } })
    await prisma.mailTestAddress.updateMany({ where: { id: addressId }, data: { disabledAt: null, disabledById: null } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.mailTestAddress.deleteMany({ where: { operatorId: { in: [operatorId, otherId] } } })
    await prisma.auditLog.deleteMany({ where: { actorUserId: { in: [operatorId, otherId, managerId] } } })
    await prisma.user.deleteMany({ where: { id: { in: [operatorId, otherId, managerId, clientId] } } })
    await prisma.$disconnect()
  })

  it('stores the allowlist normalised and audits it with a mask only', async () => {
    const row = await prisma.mailTestAddress.findUniqueOrThrow({ where: { id: addressId } })
    expect(row).toMatchObject({ operatorId, normalizedAddress: address, label: 'Gmail', createdById: managerId, disabledAt: null })
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: addressId, action: 'mail_test_address.allowed' } })
    expect(JSON.stringify(audit.after)).not.toContain(address)
    auth.user = user(managerId)
    expect((await allow({ operatorId, address, label: 'Gmail' })).status).toBe(409)
    expect((await allow({ operatorId, address: '*@example.test', label: 'Any' })).status).toBe(400)
    expect((await allow({ operatorId: clientId, address: `x-${tag}@example.test`, label: 'Client' })).status).toBe(400)
    auth.user = user(operatorId, { platformRole: 'customer', teamRole: 'manager' })
    expect((await allow({ operatorId, address: `y-${tag}@example.test`, label: 'Nope' })).status).toBe(403)
  })

  it('sends one marked, synthetic letter to the allowlisted address and keeps it out of campaigns', async () => {
    const draft = await drafts.createMailDraft({ name: `Draft ${tag}`, scenario: 'marketing', content: {
      version: 1, subject: 'Draft subject', document: text('Draft body'), type: 'promo', channel: 'email',
      audience: { kind: 'manual', emails: [`${clientId}@example.test`] }, card: emptyCard, attachments: [],
    } }, ['marketing_email', 'notify'], { user: auth.user as never, request: new NextRequest('http://localhost/api/admin/mailings/drafts', { method: 'POST' }) })
    if (!draft.ok) throw new Error(draft.error)
    const before = await prisma.mailDraft.findUniqueOrThrow({ where: { id: draft.value.id } })
    const consentBefore = await prisma.user.findUniqueOrThrow({ where: { id: clientId }, select: { marketingConsent: true, notificationsSubscribed: true } })

    const response = await post({ scenario: 'marketing', content: marketing(), testAddressId: addressId })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, test: true, status: 'smtp_accepted', subject: '[Тест] Synthetic offer Anna' })
    expect(sendEmailMock).toHaveBeenCalledTimes(1)
    const [to, subject, html, options] = sendEmailMock.mock.calls[0]
    expect(to).toBe(address)
    expect(subject).toBe('[Тест] Synthetic offer Anna')
    expect(html).toContain('Hello Anna')
    expect(html).toContain('&lt;Anna&gt; Test &amp; recipient@example.test')
    expect(html).not.toContain('border-top:4px solid')
    expect(html).toContain('https://shop.test/lv/privacy')
    expect(html).not.toMatch(/token=|unsubscribe\?/u)
    expect(options).not.toHaveProperty('listUnsubscribeUrl')

    const [stored] = await tests()
    expect(stored).toMatchObject({ kind: 'test', status: 'finished', scenario: 'marketing', access: 'marketing_email', draftId: null })
    expect((stored.snapshot as { audience: unknown }).audience).toEqual({ kind: 'test', key: addressId })
    expect(JSON.stringify(stored.snapshot)).not.toContain(address)
    expect(stored.deliveries).toHaveLength(1)
    expect(stored.deliveries[0]).toMatchObject({ status: 'smtp_accepted', emailMask: '***@example.test', accountId: null })
    const actions = (await prisma.auditLog.findMany({ where: { entityId: stored.id }, orderBy: { sequence: 'asc' } })).map(row => row.action)
    expect(actions).toEqual(['mail_test.started', 'mail_test.finished'])

    expect(await prisma.mailSend.count({ where: { actorId: operatorId, kind: 'campaign' } })).toBe(0)
    expect(await prisma.userNotification.count({ where: { userId: clientId } })).toBe(0)
    const after = await prisma.mailDraft.findUniqueOrThrow({ where: { id: draft.value.id } })
    expect({ status: after.status, revision: after.revision, sentAt: after.sentAt }).toEqual({ status: before.status, revision: before.revision, sentAt: before.sentAt })
    expect(await prisma.user.findUniqueOrThrow({ where: { id: clientId }, select: { marketingConsent: true, notificationsSubscribed: true } })).toEqual(consentBefore)

    const listed = await (await testRoute.GET()).json()
    expect(listed.tests).toHaveLength(1)
    expect(listed.tests[0]).toMatchObject({ id: stored.id, delivery: { status: 'smtp_accepted' } })
  })

  it('uses the account promotional layout without adding account effects or client unsubscribe headers', async () => {
    const body = { scenario: 'marketing', accountPromo: true, content: marketing(), testAddressId: addressId }
    expect((await post(body)).status).toBe(200)
    expect(sendEmailMock).toHaveBeenCalledTimes(1)
    const [to, , html, options] = sendEmailMock.mock.calls[0]
    expect(to).toBe(address)
    expect(html).toContain('border-top:4px solid #7c3aed')
    expect(html).toContain('https://shop.test/lv/privacy')
    expect(html).not.toMatch(/token=|unsubscribe\?/u)
    expect(options).not.toHaveProperty('listUnsubscribeUrl')
    expect(options).not.toHaveProperty('attachments')
    expect(await prisma.userNotification.count({ where: { userId: clientId } })).toBe(0)
  })

  it('replays the same key without a second letter and refuses the key for another letter', async () => {
    const key = randomUUID()
    const body = { scenario: 'marketing', content: marketing(), testAddressId: addressId }
    expect((await post(body, key)).status).toBe(200)
    const again = await post(body, key)
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ replayed: true, status: 'smtp_accepted' })
    expect((await post({ ...body, content: marketing('Changed') }, key)).status).toBe(409)
    expect(sendEmailMock).toHaveBeenCalledTimes(1)
  })

  it('after an unknown SMTP outcome sends again only with the operator confirmation', async () => {
    sendEmailMock.mockResolvedValueOnce('smtp_unknown')
    const body = { scenario: 'marketing', content: marketing(), testAddressId: addressId }
    const first = await post(body)
    expect(await first.json()).toMatchObject({ status: 'smtp_unknown' })
    const blocked = await post(body)
    expect(blocked.status).toBe(409)
    expect(await blocked.json()).toMatchObject({ error: 'previous_test_unknown' })
    expect(sendEmailMock).toHaveBeenCalledTimes(1)
    const confirmed = await post({ ...body, confirmAfterUnknown: true })
    expect(await confirmed.json()).toMatchObject({ status: 'smtp_accepted' })
    expect(sendEmailMock).toHaveBeenCalledTimes(2)
  })

  it('limits tests per address and per operator in the window', async () => {
    const body = { scenario: 'notification', content: service(), testAddressId: addressId }
    for (let i = 0; i < 3; i += 1) expect((await post(body)).status).toBe(200)
    const limited = await post(body)
    expect(limited.status).toBe(429)
    expect(await limited.json()).toMatchObject({ error: 'test_rate_limited' })
    expect(sendEmailMock).toHaveBeenCalledTimes(3)
    // A second address of the same operator is still limited by the operator count (5).
    const second = await prisma.mailTestAddress.create({ data: { operatorId, normalizedAddress: `second-${tag}@example.test`, label: 'Second', createdById: managerId } })
    try {
      expect((await post({ ...body, testAddressId: second.id })).status).toBe(200)
      expect((await post({ ...body, testAddressId: second.id })).status).toBe(200)
      expect((await post({ ...body, testAddressId: second.id })).status).toBe(429)
    } finally {
      await prisma.mailDeliveryAttempt.deleteMany({ where: { delivery: { send: { actorId: operatorId } } } })
      await prisma.mailDelivery.deleteMany({ where: { send: { actorId: operatorId } } })
      await prisma.mailSend.deleteMany({ where: { actorId: operatorId } })
      await prisma.mailTestAddress.delete({ where: { id: second.id } })
    }
  })

  it('refuses addresses that are not the caller\'s, disabled ones and scenarios without the right', async () => {
    const body = { scenario: 'marketing', content: marketing(), testAddressId: otherAddressId }
    expect((await post(body)).status).toBe(403)
    auth.user = user(managerId)
    const disabled = await addressRoute.DELETE(new NextRequest(`http://localhost/api/admin/mailings/test-addresses/${addressId}`, { method: 'DELETE' }), { params: Promise.resolve({ id: addressId }) })
    expect(disabled.status).toBe(200)
    expect(await prisma.auditLog.count({ where: { entityId: addressId, action: 'mail_test_address.disabled' } })).toBe(1)
    auth.user = user(operatorId)
    expect((await post({ ...body, testAddressId: addressId })).status).toBe(403)
    auth.user = user(operatorId, { platformRole: 'customer', teamRole: 'manager' })
    expect((await post({ scenario: 'notification', content: service(), testAddressId: addressId })).status).toBe(403)
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(await prisma.mailSend.count({ where: { actorId: operatorId } })).toBe(0)
  })

  it('does not send when the address is revoked right before SMTP', async () => {
    revoke.onCall = 2
    const response = await post({ scenario: 'marketing', content: marketing(), testAddressId: addressId })
    expect(await response.json()).toMatchObject({ status: 'skipped', reason: 'test_address_revoked' })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })
})
