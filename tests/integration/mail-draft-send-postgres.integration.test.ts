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
vi.mock('@/lib/mailer', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/mailer')>(), sendCampaignEmailOnce: sendEmailMock }))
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
  const recoverySends: string[] = []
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
  const post = (route: 'accounts' | 'broadcast', body: Record<string, unknown>, key = randomUUID()) => {
    const url = route === 'accounts' ? 'http://localhost/api/admin/notifications/send' : 'http://localhost/api/admin/broadcast'
    const request = new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'idempotency-key': key } })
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
    sendEmailMock.mockResolvedValue('smtp_accepted')
  })

  afterEach(async () => {
    await prisma.mailDeliveryAttempt.deleteMany({ where: { delivery: { send: { actorId: adminId } } } })
    await prisma.mailDelivery.deleteMany({ where: { send: { actorId: adminId } } })
    await prisma.mailSendAsset.deleteMany({ where: { send: { actorId: adminId } } })
    await prisma.mailSend.deleteMany({ where: { actorId: adminId } })
    await prisma.mailDraft.deleteMany({ where: { createdById: adminId } })
    await prisma.userNotification.deleteMany({ where: { userId: { in: clients } } })
    await prisma.mediaAsset.deleteMany({ where: { name: { in: assets } } })
    await prisma.user.updateMany({ where: { id: { in: clients } }, data: { marketingConsent: true, notificationsSubscribed: true } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.auditLog.deleteMany({
      where: { OR: [
        { actorUserId: adminId },
        { actorUserId: 'system:mailings-recovery', entityType: 'mail_send', entityId: { in: recoverySends } },
      ] },
    })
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
    const send = await prisma.mailSend.findUniqueOrThrow({ where: { id: body.sendId }, include: { deliveries: { include: { attempts: true } } } })
    expect(send).toMatchObject({ status: 'finished', draftId: id, draftRevision: revision })
    expect(send.deliveries.map(item => item.status).sort()).toEqual(['app_created', 'app_created', 'smtp_accepted', 'smtp_accepted'])
    expect(send.deliveries.every(item => item.attempts.length === 1)).toBe(true)
    const audit = await prisma.auditLog.findMany({ where: { entityType: 'mail_send', entityId: send.id }, orderBy: { sequence: 'asc' } })
    expect(audit.map(entry => entry.action)).toEqual(['mail_send.started', 'mail_send.finished'])
    expect(JSON.stringify(audit.map(entry => entry.after))).not.toContain('@example.test')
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

  it('a confirmed SMTP refusal on one of two letters makes the send partial', async () => {
    sendEmailMock.mockResolvedValueOnce('smtp_accepted').mockResolvedValueOnce('failed_confirmed')
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email' }))
    const body = await (await post('accounts', { draftId: id, draftRevision: revision })).json()
    expect(body).toMatchObject({ emailsSent: 1, emailsFailed: 1, draft: { status: 'partial' } })
    expect(await row(id)).toMatchObject({ status: 'partial', sendResult: { groups: expect.arrayContaining([expect.objectContaining({ status: 'failed_confirmed', count: 1 })]) } })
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
    sendEmailMock.mockImplementation(async () => { entered(); await gate; return 'smtp_accepted' })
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
    expect(await row(id)).toMatchObject({ status: 'sent', sendResult: { groups: [expect.objectContaining({ status: 'smtp_accepted', count: 2 })] } })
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

  it('replays an ambiguous SMTP result before checking the changed draft, and refuses a different request under the key', async () => {
    sendEmailMock.mockResolvedValue('smtp_unknown')
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email' }))
    const payload = { draftId: id, draftRevision: revision }
    const key = randomUUID()
    const first = await (await post('accounts', payload, key)).json()
    expect(first).toMatchObject({ emailsUnknown: 2, draft: { status: 'unknown' } })
    const retry = await (await post('accounts', payload, key)).json()
    expect(retry).toMatchObject({ sendId: first.sendId, emailsUnknown: 2, replayed: true })
    const conflict = await post('accounts', { ...payload, draftRevision: revision + 1 }, key)
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toEqual({ error: 'idempotency_conflict' })
    expect(sendEmailMock).toHaveBeenCalledTimes(2)
    expect(await prisma.mailDeliveryAttempt.count({ where: { delivery: { sendId: first.sendId } } })).toBe(2)
  })

  it.each(['history', 'worker'])('%s reconciles an abandoned send under the send lock without retrying SMTP', async (source) => {
    const { reconcileHistory } = await import('@/lib/mailings/history-actions')
    const { reconcileCampaignFromWorker } = await import('@/lib/mailings/reconcile-campaign')
    const { withMailSendLock } = await import('@/lib/mailings/send-lock')
    const { mailHistoryDetail } = await import('@/lib/mailings/history')
    const { id: draftId, revision } = await createDraft('notification', accountsContent({ channel: 'email' }))
    await prisma.mailDraft.update({ where: { id: draftId }, data: { status: 'sending', revision: revision + 1 } })
    const id = randomUUID()
    recoverySends.push(id)
    await prisma.mailSend.create({
      data: {
        id, kind: 'campaign', actorId: adminId, actorName: admin.name, name: 'Interrupted test', subject: 'Test',
        scenario: 'notification', access: 'notify', channels: ['email'], snapshotVersion: 1, snapshot: {},
        draftId, draftRevision: revision, idempotencyKey: randomUUID(), requestHash: 'a'.repeat(64), ownerToken: randomUUID(), heartbeatAt: new Date(),
        deliveries: { create: [
          { channel: 'email', targetKey: randomUUID(), status: 'started', startedAt: new Date(),
            attempts: { create: { number: 1, correlationId: randomUUID() } } },
          { channel: 'email', targetKey: randomUUID() },
        ] },
      },
    })
    await withMailSendLock(id, async () => {
      expect(await mailHistoryDetail(id, ['notify'])).toMatchObject({ execution: 'active' })
      expect(await reconcileHistory(id, actor())).toMatchObject({ status: 409, body: { error: 'mail_send_execution_lock_held' } })
      expect(await reconcileCampaignFromWorker(id, adminId)).toBe('mail_send_execution_lock_held')
    })
    expect(await mailHistoryDetail(id, ['notify'])).toMatchObject({ execution: 'unconfirmed' })
    const viewer = actor()
    viewer.user = { ...viewer.user, platformRole: 'customer' }
    expect(await reconcileHistory(id, viewer)).toEqual({ status: 404, body: { error: 'not_found' } })
    expect(await reconcileCampaignFromWorker(id, clients[0])).toBe('not_found')
    expect(await reconcileCampaignFromWorker(id, '')).toBe('not_found')
    if (source === 'worker') {
      const outcomes = await Promise.all([
        reconcileCampaignFromWorker(id, adminId),
        reconcileCampaignFromWorker(id, adminId),
      ])
      expect(outcomes.filter(outcome => outcome === 'interrupted')).toHaveLength(1)
      expect(outcomes.find(outcome => outcome !== 'interrupted')).toMatch(/^mail_send_(already_finished|execution_lock_held)$/u)
    } else {
      expect(await reconcileHistory(id, actor())).toEqual({ status: 200, body: { ok: true, status: 'interrupted' } })
    }
    expect(await reconcileCampaignFromWorker(id, adminId)).toBe('mail_send_already_finished')
    expect((await prisma.mailDelivery.findMany({ where: { sendId: id }, select: { status: true } })).map(row => row.status).sort())
      .toEqual(['not_started', 'smtp_unknown'])
    expect(await row(draftId)).toMatchObject({ status: 'unknown' })
    expect(await prisma.mailDeliveryAttempt.findMany({
      where: { delivery: { sendId: id } }, select: { outcome: true },
    })).toEqual([{ outcome: 'smtp_unknown' }])
    const auditRows = await prisma.auditLog.findMany({ where: { entityId: id, action: 'mail_send.reconciled' } })
    expect(auditRows).toHaveLength(1)
    if (source === 'worker') {
      expect(auditRows[0]).toMatchObject({
        actorUserId: 'system:mailings-recovery', after: { originalActorId: adminId },
        sessionHash: null, ipAddress: null, userAgent: null,
      })
    } else {
      expect(auditRows[0]).toMatchObject({ actorUserId: adminId })
    }
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('makes an independent draft from history and removes expired identifiers without losing the claim', async () => {
    const { anonymizeHistory, makeDraftFromHistory } = await import('@/lib/mailings/history-actions')
    const { id, revision } = await createDraft('notification', accountsContent({ channel: 'email' }))
    const key = randomUUID()
    const payload = { draftId: id, draftRevision: revision }
    const { sendId } = await (await post('accounts', payload, key)).json()
    const before = await prisma.mailSend.findUniqueOrThrow({ where: { id: sendId } })
    await prisma.mailDraft.delete({ where: { id } })
    const copy = await makeDraftFromHistory(sendId, actor())
    expect(copy.status).toBe(200)
    expect((await row(String(copy.body.id))).content).toMatchObject({ audience: null, attachments: [], subject: 'Synthetic subject' })
    const request = { mode: 'retention', ticket: 'SYNTHETIC-180' }
    expect(await anonymizeHistory(sendId, request, actor())).toMatchObject({ status: 409 })
    await prisma.mailSend.update({ where: { id: sendId }, data: { finishedAt: new Date('2025-01-01') } })
    const preview = await anonymizeHistory(sendId, request, actor())
    expect(preview).toMatchObject({ status: 200, body: { count: 4, dryRun: true, scope: expect.stringMatching(/^[a-f0-9]{64}$/u) } })
    expect(await anonymizeHistory(sendId, { ...request, expectedCount: 1, expectedScope: preview.body.scope }, actor())).toMatchObject({ status: 409 })
    expect(await anonymizeHistory(sendId, { ...request, expectedCount: 4, expectedScope: preview.body.scope }, actor())).toMatchObject({ status: 200, body: { count: 4 } })
    const rows = await prisma.mailDelivery.findMany({ where: { sendId }, select: { accountId: true, emailMask: true, anonymizedAt: true } })
    expect(rows).toEqual(Array.from({ length: 4 }, () => ({ accountId: null, emailMask: null, anonymizedAt: expect.any(Date) })))
    expect(await prisma.mailSend.findUniqueOrThrow({ where: { id: sendId } })).toMatchObject({ totals: before.totals, snapshot: before.snapshot, idempotencyKey: before.idempotencyKey })
    expect(await (await post('accounts', payload, key)).json()).toMatchObject({ sendId, replayed: true })
    expect(sendEmailMock).toHaveBeenCalledTimes(2)
  })

  it('requires explicit proof for an old sending draft and records unknown', async () => {
    const { reconcileLegacyDraft } = await import('@/lib/mailings/history-actions')
    const { id } = await createDraft('notification', accountsContent())
    await prisma.mailDraft.update({ where: { id }, data: { status: 'sending', revision: 2 } })
    expect(await reconcileLegacyDraft(id, { ticket: 'SYNTHETIC-STOP' }, actor())).toMatchObject({ status: 400 })
    expect(await reconcileLegacyDraft(id, { ticket: 'SYNTHETIC-STOP', verifiedStopped: true }, actor()))
      .toMatchObject({ status: 200, body: { status: 'unknown' } })
    expect(await row(id)).toMatchObject({ status: 'unknown', revision: 3 })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('projects only reliable archive data and filters the history before pagination', async () => {
    const { appendServerAudit } = await import('@/lib/server-audit')
    const { listLegacyMailHistory, listMailHistory, mailHistoryDetail } = await import('@/lib/mailings/history')
    const { user, request } = actor()
    const batch = randomUUID()
    await prisma.$transaction(async tx => {
      await appendServerAudit(tx, request, user, {
        action: 'broadcast.prepared', entityType: 'broadcast', entityId: batch, requestId: batch, after: { recipients: 2 },
      })
      await appendServerAudit(tx, request, user, {
        action: 'broadcast.delivery_recorded', entityType: 'broadcast', entityId: batch, requestId: batch, after: { sent: 1, failed: 1 },
      })
      await appendServerAudit(tx, request, user, {
        action: 'notification.delivery_completed', entityType: 'notification_batch', entityId: randomUUID(),
        after: { title: 'Archived account card', channel: 'app', selected: 3, appDelivered: 2 },
      })
    })
    const archive = await listLegacyMailHistory(new URLSearchParams({ author: admin.name }), ['marketing_email'])
    expect(archive.rows).toEqual([expect.objectContaining({ name: null, channel: null, status: 'recorded', totals: { sent: 1, failed: 1 } })])
    const onlyAccounts = await listLegacyMailHistory(new URLSearchParams({ q: 'Archived account card' }), ['notify'])
    expect(onlyAccounts.rows).toEqual([expect.objectContaining({ name: 'Archived account card', totals: { selected: 3, appDelivered: 2 } })])
    const { sendId } = await (await post('accounts', { userIds: [clients[0]], type: 'info', channel: 'app', title: 'New history snapshot', message: 'Synthetic' })).json()
    expect((await listMailHistory(new URLSearchParams({ q: 'New history' }), ['notify'])).rows).toEqual([expect.objectContaining({ id: sendId })])
    expect((await listMailHistory(new URLSearchParams({ q: 'New history' }), ['marketing_email'])).rows).toEqual([])
    expect(await mailHistoryDetail(sendId, ['marketing_email'])).toBeNull()
    expect(await mailHistoryDetail(sendId, ['notify'])).toMatchObject({ snapshot: { content: { card: { title: 'New history snapshot' } } } })
  })
})
