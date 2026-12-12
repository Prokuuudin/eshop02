import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'

vi.mock('server-only', () => ({}))

// Sending a saved draft (stage 4b) through the real /api/admin/notifications/send and
// /api/admin/broadcast routes on real PostgreSQL: the draft → sending → sent/partial/unknown/draft
// transitions (Д2–Д4), two tabs sending one draft, the server re-check of consents, attachment
// protection while sending, and the old request form. SMTP is a mock (no letter leaves the test);
// the caller is a synthetic admin. Run against a disposable DB:
//   ALLOW_MAIL_DRAFT_DB_TESTS=isolated-postgres DATABASE_URL=postgresql://…@127.0.0.1:…/… \
//     npx vitest run --config vitest.integration.config.ts tests/integration/mail-draft-send-postgres.integration.test.ts
// CI runs it in the `account-merge-postgres` job against a postgres service container.
const enabled = process.env.ALLOW_MAIL_DRAFT_DB_TESTS === 'isolated-postgres'
const suite = enabled ? describe : describe.skip

const { sendEmailMock, auth } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(),
  auth: { user: null as Record<string, unknown> | null },
}))
vi.mock('@/lib/mailer', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/mailer')>(), sendEmail: sendEmailMock }))
vi.mock('@/lib/server-auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/server-auth')>(),
  requireAdmin: vi.fn(async () => auth.user),
  requireAdminPermission: vi.fn(async () => auth.user),
}))
vi.mock('@/lib/site-url', () => ({ getSiteUrl: vi.fn(() => 'https://shop.test') }))

const text = (value: string) => ({ version: 1, blocks: [{ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: value }] }] }] })
const card = { title: 'Card title', message: 'Card message', link: '', image: '' }
const attachment = (name: string) => ({ path: `/api/media/${encodeURIComponent(name)}`, name: 'file.pdf', size: 3, mimeType: 'application/pdf' })

suite('sending a mail draft on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let drafts: typeof import('@/lib/mailings/draft-store')
  let media: typeof import('@/lib/media-asset-store')
  let notificationsRoute: typeof import('@/app/api/admin/notifications/send/route')
  let broadcastRoute: typeof import('@/app/api/admin/broadcast/route')
  const tag = randomUUID().slice(0, 8)
  const adminId = `mail-send-admin-${tag}`
  const clients = [`mail-send-a-${tag}`, `mail-send-b-${tag}`]
  const email = (id: string) => `${id}@example.test`
  const assets: string[] = []
  const admin = { id: adminId, email: email(adminId), name: 'Synthetic Admin', platformRole: 'admin', approvalRequired: false, auditLoggingEnabled: true }
  const actor = () => ({ user: admin as unknown as import('@/lib/server-auth').ServerUser, request: new NextRequest('http://localhost/api/admin/mailings/drafts', { method: 'POST' }) })
  const mediaActor = () => { const { user, request } = actor(); return { actor: user, request } }

  const accountsContent = (patch: Record<string, unknown> = {}) => ({
    version: 1, subject: 'Synthetic subject', document: text('Synthetic body'), type: 'info', channel: 'both',
    audience: { kind: 'accounts', userIds: clients }, card, attachments: [], ...patch,
  })
  const broadcastContent = (patch: Record<string, unknown> = {}) => ({
    version: 1, subject: 'Synthetic promo', document: text('Synthetic promo body'), type: 'promo', channel: 'email',
    audience: { kind: 'manual', emails: clients.map(email) }, card: { title: '', message: '', link: '', image: '' }, attachments: [], ...patch,
  })
  const createDraft = async (scenario: 'marketing' | 'notification', content: Record<string, unknown>) => {
    const result = await drafts.createMailDraft({ name: `Send ${tag}`, scenario, content }, ['marketing_email', 'notify'], actor())
    if (!result.ok) throw new Error(`create failed: ${result.error}`)
    return result.value
  }
  const post = (route: 'accounts' | 'broadcast', body: Record<string, unknown>) => {
    const url = route === 'accounts' ? 'http://localhost/api/admin/notifications/send' : 'http://localhost/api/admin/broadcast'
    const request = new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
    return (route === 'accounts' ? notificationsRoute : broadcastRoute).POST(request)
  }
  const row = (id: string) => prisma.mailDraft.findUniqueOrThrow({ where: { id } })
  const cards = () => prisma.userNotification.count({ where: { userId: { in: clients } } })

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'mail draft send integration tests')
    ;({ prisma } = await import('@/lib/prisma'))
    drafts = await import('@/lib/mailings/draft-store')
    media = await import('@/lib/media-asset-store')
    notificationsRoute = await import('@/app/api/admin/notifications/send/route')
    broadcastRoute = await import('@/app/api/admin/broadcast/route')
    await prisma.user.create({ data: { id: adminId, email: email(adminId), passwordHash: '$2b$12$synthetic', name: 'Synthetic Admin', platformRole: 'admin', updatedAt: new Date() } })
    for (const id of clients) {
      await prisma.user.create({ data: {
        id, email: email(id), passwordHash: '$2b$12$synthetic', name: 'Synthetic Client', updatedAt: new Date(),
        marketingConsent: true, notificationsSubscribed: true, notificationChannel: 'both',
      } })
    }
  })

  beforeEach(() => {
    auth.user = admin
    sendEmailMock.mockReset()
    sendEmailMock.mockResolvedValue(undefined)
  })

  afterEach(async () => {
    await prisma.mailDraft.deleteMany({ where: { createdById: adminId } })
    await prisma.userNotification.deleteMany({ where: { userId: { in: clients } } })
    await prisma.mediaAsset.deleteMany({ where: { name: { in: assets } } })
    await prisma.user.updateMany({ where: { id: { in: clients } }, data: { marketingConsent: true, notificationsSubscribed: true } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.auditLog.deleteMany({ where: { actorUserId: adminId } })
    await prisma.user.deleteMany({ where: { id: { in: [adminId, ...clients] } } })
    await prisma.$disconnect()
  })

  it('sends the saved revision to accounts and marks the draft sent (cards and letters delivered)', async () => {
    const { id, revision } = await createDraft('notification', accountsContent())
    const response = await post('accounts', { draftId: id, draftRevision: revision })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ ok: true, appDelivered: 2, emailsSent: 2, draft: { id, status: 'sent', revision: 3 } })
    expect(sendEmailMock).toHaveBeenCalledTimes(2)
    expect(await cards()).toBe(2)
    const stored = await row(id)
    expect(stored).toMatchObject({ status: 'sent', revision: 3 })
    expect(stored.sentAt).toBeInstanceOf(Date)
    expect(stored.sendResult).toMatchObject({ delivered: 4, failed: 0, interrupted: false, route: 'accounts' })
    const audit = await prisma.auditLog.findMany({ where: { entityType: 'mail_draft', entityId: id }, orderBy: { sequence: 'asc' } })
    expect(audit.map((entry) => entry.action)).toEqual(['mail_draft.created', 'mail_draft.send_started', 'mail_draft.send_finished'])
    expect(JSON.stringify(audit.map((entry) => entry.after))).not.toContain('@example.test')
  })

  it('sends only what the draft holds, never fields of the request', async () => {
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email', audience: { kind: 'accounts', userIds: [clients[0]] } }))
    const response = await post('accounts', { draftId: id, draftRevision: revision, userIds: clients, channel: 'both', title: 'Injected' })
    expect(response.status).toBe(200)
    expect(sendEmailMock).toHaveBeenCalledTimes(1)
    expect(sendEmailMock.mock.calls[0][0]).toBe(email(clients[0]))
    expect(sendEmailMock.mock.calls[0][1]).toBe('Synthetic subject')
    expect(await cards()).toBe(0)
  })

  it('an SMTP error on one of two letters makes the send partial (Д3)', async () => {
    sendEmailMock.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('smtp timeout'))
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email' }))
    const body = await (await post('accounts', { draftId: id, draftRevision: revision })).json()
    expect(body).toMatchObject({ emailsSent: 1, emailsFailed: 1, draft: { status: 'partial' } })
    expect(await row(id)).toMatchObject({ status: 'partial', sendResult: expect.objectContaining({ delivered: 1, failed: 1 }) })
  })

  it('SMTP errors on every letter leave the result unknown, never a draft again (Д3)', async () => {
    sendEmailMock.mockRejectedValue(new Error('connection reset after DATA'))
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email' }))
    const body = await (await post('accounts', { draftId: id, draftRevision: revision })).json()
    expect(body).toMatchObject({ emailsSent: 0, emailsFailed: 2, draft: { status: 'unknown' } })
    const stored = await row(id)
    expect(stored.status).toBe('unknown')
    expect(stored.sentAt).toBeInstanceOf(Date)
    expect(sendEmailMock).toHaveBeenCalledTimes(2)
  })

  it('re-checks consents at send time: withdrawn ones deliver nothing and the draft stays a draft (Д2)', async () => {
    const { id, revision } = await createDraft('marketing', accountsContent({ type: 'promo', channel: 'both' }))
    await prisma.user.updateMany({ where: { id: { in: clients } }, data: { marketingConsent: false } })
    const response = await post('accounts', { draftId: id, draftRevision: revision })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ appDelivered: 0, emailsPlanned: 0, emailsSent: 0, draft: { status: 'draft', revision: 3 } })
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(await cards()).toBe(0)
    const stored = await row(id)
    expect([stored.status, stored.sentAt]).toEqual(['draft', null])
  })

  it('refuses a revision other than the saved one, sending nothing (Д4)', async () => {
    const { id } = await createDraft('notification', accountsContent())
    const saved = await drafts.saveMailDraft(id, { expectedRevision: 1, content: accountsContent({ subject: 'Newer' }) }, ['notify'], actor())
    expect(saved.ok).toBe(true)
    const response = await post('accounts', { draftId: id, draftRevision: 1 })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: 'draft_conflict', revision: 2, updatedByName: 'Synthetic Admin' })
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(await row(id)).toMatchObject({ status: 'draft', revision: 2 })
  })

  it('two tabs sending one draft at once: exactly one sends (Д4)', async () => {
    const { id, revision } = await createDraft('notification', accountsContent())
    const responses = await Promise.all([1, 2, 3].map(() => post('accounts', { draftId: id, draftRevision: revision })))
    const statuses = responses.map((response) => response.status).sort()
    expect(statuses).toEqual([200, 409, 409])
    expect(sendEmailMock).toHaveBeenCalledTimes(2)
    expect(await cards()).toBe(2)
    expect(await row(id)).toMatchObject({ status: 'sent', revision: 3 })
  })

  it('a draft left `sending` by a stopped process is never sent again or reset', async () => {
    const { id, revision } = await createDraft('notification', accountsContent())
    await prisma.mailDraft.update({ where: { id }, data: { status: 'sending', revision: revision + 1 } })
    for (const draftRevision of [revision, revision + 1]) {
      const response = await post('accounts', { draftId: id, draftRevision })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: 'draft_not_editable', status: 'sending' })
    }
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(await row(id)).toMatchObject({ status: 'sending', revision: revision + 1 })
  })

  it('a sent draft is not sent a second time', async () => {
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email' }))
    expect((await post('accounts', { draftId: id, draftRevision: revision })).status).toBe(200)
    const again = await post('accounts', { draftId: id, draftRevision: 3 })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: 'draft_not_editable', status: 'sent' })
    expect(sendEmailMock).toHaveBeenCalledTimes(2)
  })

  it('keeps the attachments while the draft is being sent and after it is sent', async () => {
    const name = `${Date.now()}-${tag}-offer.pdf`
    await prisma.mediaAsset.create({ data: { name, mimeType: 'application/pdf', size: 3, data: new Uint8Array([37, 80, 68]) } })
    assets.push(name)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let entered!: () => void
    const sending = new Promise<void>((resolve) => { entered = resolve })
    sendEmailMock.mockImplementation(async () => { entered(); await gate })
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email', attachments: [attachment(name)] }))
    const send = post('accounts', { draftId: id, draftRevision: revision })
    await sending
    expect((await row(id)).status).toBe('sending')
    expect(await media.deleteMediaAssets([name], mediaActor())).toEqual({ deleted: [], inUse: [name] })
    release()
    expect((await send).status).toBe(200)
    expect((await row(id)).status).toBe('sent')
    expect(await media.deleteMediaAssets([name], mediaActor())).toEqual({ deleted: [], inUse: [name] })
    expect(sendEmailMock.mock.calls[0][3]).toMatchObject({ attachments: [expect.objectContaining({ filename: 'file.pdf' })] })
  })

  it('refuses to start when an attachment of the draft is gone, writing nothing', async () => {
    const name = `${Date.now()}-${tag}-gone.pdf`
    await prisma.mediaAsset.create({ data: { name, mimeType: 'application/pdf', size: 3, data: new Uint8Array([37, 80, 68]) } })
    assets.push(name)
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email', attachments: [attachment(name)] }))
    await prisma.mediaAsset.delete({ where: { name } })
    const response = await post('accounts', { draftId: id, draftRevision: revision })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'asset_not_found' })
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(await row(id)).toMatchObject({ status: 'draft', revision })
  })

  it('a caller without the draft\'s access does not find it; a draft goes only to its own route', async () => {
    const notify = await createDraft('notification', accountsContent())
    auth.user = { ...admin, platformRole: 'customer', teamRole: 'manager' }
    const hidden = await post('broadcast', { draftId: notify.id, draftRevision: notify.revision })
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toMatchObject({ error: 'draft_not_found' })
    auth.user = admin
    const wrongRoute = await post('broadcast', { draftId: notify.id, draftRevision: notify.revision })
    expect(wrongRoute.status).toBe(400)
    expect(await wrongRoute.json()).toMatchObject({ error: 'draft_route_mismatch' })
    expect(await row(notify.id)).toMatchObject({ status: 'draft', revision: 1 })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed draft reference and a preview of a draft', async () => {
    const { id } = await createDraft('notification', accountsContent())
    expect((await post('accounts', { draftId: id })).status).toBe(400)
    expect((await post('accounts', { draftId: '../x', draftRevision: 1 })).status).toBe(400)
    expect((await post('accounts', { draftId: id, draftRevision: 1, dryRun: true })).status).toBe(400)
  })

  it('broadcast: sends the picked addresses of a draft and marks it sent', async () => {
    const { id, revision } = await createDraft('marketing', broadcastContent())
    const response = await post('broadcast', { draftId: id, draftRevision: revision })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, sent: 2, failed: 0, draft: { id, status: 'sent', revision: 3 } })
    expect(sendEmailMock.mock.calls.map((call) => call[0]).sort()).toEqual(clients.map(email).sort())
    expect(await row(id)).toMatchObject({ status: 'sent', sendResult: expect.objectContaining({ route: 'broadcast', delivered: 2 }) })
  })

  it('broadcast: every letter failing leaves the result unknown', async () => {
    sendEmailMock.mockRejectedValue(new Error('smtp 451'))
    const { id, revision } = await createDraft('marketing', broadcastContent())
    const body = await (await post('broadcast', { draftId: id, draftRevision: revision })).json()
    expect(body).toMatchObject({ sent: 0, failed: 2, draft: { status: 'unknown' } })
  })

  it('broadcast: consent withdrawn after saving → nobody eligible, the draft is untouched', async () => {
    const { id, revision } = await createDraft('marketing', broadcastContent())
    await prisma.user.updateMany({ where: { id: { in: clients } }, data: { marketingConsent: false } })
    const response = await post('broadcast', { draftId: id, draftRevision: revision })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'no_recipients', notEligible: 2 })
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(await row(id)).toMatchObject({ status: 'draft', revision })
  })

  it('the old request forms without a draft still work as before', async () => {
    const accounts = await post('accounts', { userIds: [clients[0]], type: 'info', channel: 'email', title: 'Legacy', message: 'Legacy text' })
    expect(accounts.status).toBe(200)
    const accountsBody = await accounts.json()
    expect(accountsBody).toMatchObject({ ok: true, emailsSent: 1 })
    expect(accountsBody).not.toHaveProperty('draft')
    const broadcast = await post('broadcast', { audience: { list: 'marketing_all', emails: [email(clients[1])] }, subject: 'Legacy', body: 'Legacy body' })
    expect(broadcast.status).toBe(200)
    const broadcastBody = await broadcast.json()
    expect(broadcastBody).toMatchObject({ ok: true, sent: 1 })
    expect(broadcastBody).not.toHaveProperty('draft')
  })
})
