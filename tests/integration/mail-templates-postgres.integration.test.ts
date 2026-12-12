import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'

vi.mock('server-only', () => ({}))

// Mailing templates (stage 4c) through the real /api/admin/mailings/templates and /drafts routes on
// real PostgreSQL: the full template cycle with revision conflicts, a template from a mailing and a
// mailing from a template (an independent copy without recipients or attachments), the explicit
// audience before a send, permissions, protection of the images a template uses, and that no
// template operation sends anything. SMTP is a mock that must never be called; synthetic data only.
// Run against a disposable DB:
//   ALLOW_MAIL_DRAFT_DB_TESTS=isolated-postgres DATABASE_URL=postgresql://…@127.0.0.1:…/… \
//     npx vitest run --config vitest.integration.config.ts tests/integration/mail-templates-postgres.integration.test.ts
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
  requireAdmin: vi.fn(async () => auth.user ?? NextResponse.json({ error: 'unauthorized' }, { status: 401 })),
  requireAdminPermission: vi.fn(async () => auth.user ?? NextResponse.json({ error: 'unauthorized' }, { status: 401 })),
}))
vi.mock('@/lib/site-url', () => ({ getSiteUrl: vi.fn(() => 'https://shop.test') }))

const text = (value: string) => ({ version: 1, blocks: [{ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: value }] }] }] })

suite('mail templates on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let saved: typeof import('@/lib/mailings/saved-mail')
  let media: typeof import('@/lib/media-asset-store')
  let templatesRoute: typeof import('@/app/api/admin/mailings/templates/route')
  let templateRoute: typeof import('@/app/api/admin/mailings/templates/[id]/route')
  let duplicateRoute: typeof import('@/app/api/admin/mailings/templates/[id]/duplicate/route')
  let draftsRoute: typeof import('@/app/api/admin/mailings/drafts/route')
  let draftRoute: typeof import('@/app/api/admin/mailings/drafts/[id]/route')
  let notificationsRoute: typeof import('@/app/api/admin/notifications/send/route')
  let broadcastRoute: typeof import('@/app/api/admin/broadcast/route')
  const tag = randomUUID().slice(0, 8)
  const adminId = `mail-tpl-admin-${tag}`
  const otherId = `mail-tpl-other-${tag}`
  const clientId = `mail-tpl-client-${tag}`
  const email = (id: string) => `${id}@example.test`
  const admin = { id: adminId, email: email(adminId), name: 'Synthetic Admin', platformRole: 'admin', approvalRequired: false, auditLoggingEnabled: true }
  const other = { ...admin, id: otherId, email: email(otherId), name: 'Synthetic Second Admin' }
  const banner = `broadcast-banner-${randomUUID()}.png`
  const assets: string[] = []

  const req = (url: string, method: string, body?: unknown) =>
    new NextRequest(`http://localhost${url}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() } }) })
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
  const json = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })
  const marketingTemplate = (patch: Record<string, unknown> = {}) => ({
    version: 1, subject: 'Hello {first_name}', document: { ...text('Synthetic promo'), preheader: 'Synthetic preheader' }, type: 'promo',
    card: { title: 'Card', message: 'Card text', link: '/lv/catalog', image: '' }, ...patch,
  })
  const createTemplate = async (kind: 'marketing' | 'service', content: unknown, name = `Template ${tag}`) => {
    const { status, body } = await json(await templatesRoute.POST(req('/api/admin/mailings/templates', 'POST', { name, kind, content })))
    expect(status).toBe(201)
    return body as { id: string; revision: number }
  }
  const templateRow = (id: string) => prisma.mailTemplate.findUnique({ where: { id } })
  const nothingSent = async () => {
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(await prisma.userNotification.count({ where: { userId: clientId } })).toBe(0)
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'mail templates integration tests')
    ;({ prisma } = await import('@/lib/prisma'))
    saved = await import('@/lib/mailings/saved-mail')
    media = await import('@/lib/media-asset-store')
    templatesRoute = await import('@/app/api/admin/mailings/templates/route')
    templateRoute = await import('@/app/api/admin/mailings/templates/[id]/route')
    duplicateRoute = await import('@/app/api/admin/mailings/templates/[id]/duplicate/route')
    draftsRoute = await import('@/app/api/admin/mailings/drafts/route')
    draftRoute = await import('@/app/api/admin/mailings/drafts/[id]/route')
    notificationsRoute = await import('@/app/api/admin/notifications/send/route')
    broadcastRoute = await import('@/app/api/admin/broadcast/route')
    for (const user of [admin, other]) {
      await prisma.user.create({ data: { id: user.id, email: user.email, passwordHash: '$2b$12$synthetic', name: user.name, platformRole: 'admin', updatedAt: new Date() } })
    }
    await prisma.user.create({ data: {
      id: clientId, email: email(clientId), passwordHash: '$2b$12$synthetic', name: 'Synthetic Client', updatedAt: new Date(),
      marketingConsent: true, notificationsSubscribed: true, notificationChannel: 'both',
    } })
  })

  beforeEach(() => {
    auth.user = admin
    sendEmailMock.mockReset()
    sendEmailMock.mockResolvedValue('smtp_accepted')
  })

  afterEach(async () => {
    await prisma.mailTemplate.deleteMany({ where: { createdById: { in: [adminId, otherId] } } })
    await prisma.mailDraft.deleteMany({ where: { createdById: { in: [adminId, otherId] } } })
    await prisma.userNotification.deleteMany({ where: { userId: clientId } })
    await prisma.mediaAsset.deleteMany({ where: { name: { in: assets } } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.auditLog.deleteMany({ where: { actorUserId: { in: [adminId, otherId] } } })
    await prisma.user.deleteMany({ where: { id: { in: [adminId, otherId, clientId] } } })
    await prisma.$disconnect()
  })

  it('full cycle: create, list, read, save, conflict with another admin, rename, duplicate, delete — nothing sent', async () => {
    const { id } = await createTemplate('marketing', marketingTemplate())
    const list = await json(await templatesRoute.GET())
    const item = (list.body.templates as Record<string, unknown>[]).find((t) => t.id === id)
    expect(item).toMatchObject({ name: `Template ${tag}`, kind: 'marketing', revision: 1, createdByName: 'Synthetic Admin', updatedByName: 'Synthetic Admin' })
    expect(item).not.toHaveProperty('content')
    expect(list.body.editableKinds).toEqual(['marketing', 'service'])
    expect((await json(await templateRoute.GET(req(`/api/admin/mailings/templates/${id}`, 'GET'), ctx(id)))).body.template).toMatchObject({ content: { subject: 'Hello {first_name}' } })

    // Two admins edit revision 1: the second save is refused and names who saved, nothing overwritten.
    expect((await json(await templateRoute.PUT(req('', 'PUT', { expectedRevision: 1, content: marketingTemplate({ subject: 'Mine' }) }), ctx(id)))).status).toBe(200)
    auth.user = other
    const conflict = await json(await templateRoute.PUT(req('', 'PUT', { expectedRevision: 1, content: marketingTemplate({ subject: 'Theirs' }) }), ctx(id)))
    expect(conflict).toMatchObject({ status: 409, body: { error: 'template_conflict', revision: 2, updatedByName: 'Synthetic Admin' } })
    expect(await templateRow(id)).toMatchObject({ revision: 2, content: expect.objectContaining({ subject: 'Mine' }) })
    // «Сохранить мои правки как копию»: a new template, the original unchanged.
    const copy = await createTemplate('marketing', marketingTemplate({ subject: 'Theirs' }), `Copy — Template ${tag}`)
    expect(await templateRow(copy.id)).toMatchObject({ createdByName: 'Synthetic Second Admin', content: expect.objectContaining({ subject: 'Theirs' }) })
    auth.user = admin

    expect((await json(await templateRoute.PATCH(req('', 'PATCH', { expectedRevision: 2, name: 'Renamed' }), ctx(id)))).body).toMatchObject({ revision: 3 })
    const dup = await json(await duplicateRoute.POST(req('', 'POST', { name: 'Duplicate' }), ctx(id)))
    expect(dup.status).toBe(201)
    expect(await templateRow(dup.body.id as string)).toMatchObject({ name: 'Duplicate', revision: 1, content: expect.objectContaining({ subject: 'Mine' }) })
    expect((await json(await templateRoute.DELETE(req('', 'DELETE', { expectedRevision: 2 }), ctx(id))))).toMatchObject({ status: 409, body: { error: 'template_conflict' } })
    expect((await json(await templateRoute.DELETE(req('', 'DELETE', { expectedRevision: 3 }), ctx(id)))).status).toBe(200)
    expect(await templateRow(id)).toBeNull()

    const audit = await prisma.auditLog.findMany({ where: { entityType: 'mail_template', entityId: id }, orderBy: { sequence: 'asc' } })
    expect(audit.map((entry) => entry.action)).toEqual(['mail_template.created', 'mail_template.renamed', 'mail_template.deleted'])
    expect(await prisma.mailDraft.count({ where: { createdById: { in: [adminId, otherId] } } })).toBe(0)
    await nothingSent()
  })

  it('a template holds no recipients, channel or attachments; its kind fixes the type', async () => {
    for (const extra of [{ audience: { kind: 'accounts', userIds: [clientId] } }, { channel: 'email' }, { attachments: [] }]) {
      const response = await json(await templatesRoute.POST(req('', 'POST', { kind: 'marketing', content: marketingTemplate(extra) })))
      expect(response).toMatchObject({ status: 400, body: { error: 'invalid_content' } })
    }
    expect(await json(await templatesRoute.POST(req('', 'POST', { kind: 'service', content: marketingTemplate() }))))
      .toMatchObject({ status: 400, body: { error: 'invalid_content', reason: 'kind_mismatch' } })
    expect(await prisma.mailTemplate.count({ where: { createdById: adminId } })).toBe(0)
  })

  it('«Сохранить как шаблон» from a draft with recipients and attachments keeps the content only', async () => {
    const name = `${Date.now()}-${randomUUID().slice(0, 8)}-file.pdf`
    await prisma.mediaAsset.create({ data: { name, mimeType: 'application/pdf', size: 3, data: new Uint8Array([37, 80, 68]) } })
    assets.push(name)
    const draftContent = {
      version: 1, subject: 'Service subject', document: text('Service body'), type: 'warning', channel: 'email',
      audience: { kind: 'accounts', userIds: [clientId], filter: 'email' }, card: { title: 'T', message: 'M', link: '', image: '' },
      attachments: [{ path: `/api/media/${encodeURIComponent(name)}`, name: 'file.pdf', size: 3, mimeType: 'application/pdf' }],
    }
    const draft = await json(await draftsRoute.POST(req('', 'POST', { name: 'Draft', scenario: 'notification', content: draftContent })))
    expect(draft.status).toBe(201)
    const stored = await prisma.mailDraft.findUniqueOrThrow({ where: { id: draft.body.id as string } })
    const parsed = saved.parseMailDraftContent('notification', stored.content)
    if (!parsed.ok) throw new Error(parsed.error)
    const { id } = await createTemplate(saved.templateKindOfScenario('notification'), saved.templateContentFromDraft(parsed.content))
    const template = await templateRow(id)
    expect(template).toMatchObject({ kind: 'service', content: { subject: 'Service subject', type: 'warning', card: { title: 'T' } } })
    expect(Object.keys(template?.content as object).sort()).toEqual(['card', 'document', 'subject', 'type', 'version'])
    expect(JSON.stringify(template?.content)).not.toContain(clientId)
    expect(JSON.stringify(template?.content)).not.toContain(name)
    // The draft is untouched: still a draft with its recipients and attachment.
    expect(await prisma.mailDraft.findUniqueOrThrow({ where: { id: stored.id } })).toMatchObject({ status: 'draft', revision: 1, attachmentNames: [name] })
    await nothingSent()
  })

  it('a mailing from a template is an independent copy; changing or deleting the template does not touch it', async () => {
    const { id } = await createTemplate('marketing', marketingTemplate())
    const template = await json(await templateRoute.GET(req('', 'GET'), ctx(id)))
    const content = saved.draftContentFromTemplate((template.body.template as { content: import('@/lib/mailings/saved-mail').MailTemplateContent }).content)
    const draft = await json(await draftsRoute.POST(req('', 'POST', { name: `Template ${tag}`, scenario: saved.scenarioOfTemplateKind('marketing'), content })))
    expect(draft.status).toBe(201)
    const draftId = draft.body.id as string
    const before = await prisma.mailDraft.findUniqueOrThrow({ where: { id: draftId } })
    expect(before).toMatchObject({ status: 'draft', access: 'marketing_email', attachmentNames: [], content: expect.objectContaining({ audience: null, attachments: [], subject: 'Hello {first_name}' }) })

    expect((await json(await templateRoute.PUT(req('', 'PUT', { expectedRevision: 1, content: marketingTemplate({ subject: 'Changed later' }) }), ctx(id)))).status).toBe(200)
    expect((await json(await templateRoute.DELETE(req('', 'DELETE', { expectedRevision: 2 }), ctx(id)))).status).toBe(200)
    const after = await prisma.mailDraft.findUniqueOrThrow({ where: { id: draftId } })
    expect(after.content).toEqual(before.content)
    expect(after.revision).toBe(before.revision)
    expect((await json(await draftRoute.GET(req('', 'GET'), ctx(draftId)))).body.draft).toMatchObject({ content: { subject: 'Hello {first_name}' } })
    await nothingSent()
  })

  it('a mailing from a template cannot be sent until its audience is chosen explicitly', async () => {
    const { id } = await createTemplate('service', { ...marketingTemplate(), type: 'info' })
    const content = saved.draftContentFromTemplate((await templateRow(id))!.content as import('@/lib/mailings/saved-mail').MailTemplateContent)
    const service = await json(await draftsRoute.POST(req('', 'POST', { scenario: 'notification', content })))
    const marketing = await json(await draftsRoute.POST(req('', 'POST', { scenario: 'marketing', content: { ...content, type: 'promo' } })))
    const accounts = await notificationsRoute.POST(req('/api/admin/notifications/send', 'POST', { draftId: service.body.id, draftRevision: 1 }))
    expect(await json(accounts)).toMatchObject({ status: 400, body: { error: 'draft_route_mismatch' } })
    const broadcast = await broadcastRoute.POST(new NextRequest('http://localhost/api/admin/broadcast', {
      method: 'POST', body: JSON.stringify({ draftId: marketing.body.id, draftRevision: 1 }), headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    }))
    expect(await json(broadcast)).toMatchObject({ status: 400, body: { error: 'draft_route_mismatch' } })
    for (const draftId of [service.body.id, marketing.body.id] as string[]) {
      expect(await prisma.mailDraft.findUniqueOrThrow({ where: { id: draftId } })).toMatchObject({ status: 'draft', revision: 1 })
    }
    await nothingSent()
  })

  it('permissions: anonymous is refused; staff without marketing.manage changes nothing; reading all is allowed for the centre', async () => {
    const { id } = await createTemplate('service', { ...marketingTemplate(), type: 'info' })
    auth.user = null
    expect((await templatesRoute.GET()).status).toBe(401)
    expect((await templateRoute.GET(req('', 'GET'), ctx(id))).status).toBe(401)
    expect((await templatesRoute.POST(req('', 'POST', { kind: 'marketing', content: marketingTemplate() }))).status).toBe(401)
    // A caller the permission guard let through but who holds no centre capability (a manager).
    auth.user = { ...admin, platformRole: 'customer', teamRole: 'manager' }
    expect(await json(await templatesRoute.GET())).toMatchObject({ body: { editableKinds: [] } })
    expect((await templatesRoute.POST(req('', 'POST', { kind: 'marketing', content: marketingTemplate() }))).status).toBe(403)
    expect((await templateRoute.PUT(req('', 'PUT', { expectedRevision: 1, content: { ...marketingTemplate(), type: 'info' } }), ctx(id))).status).toBe(403)
    expect((await templateRoute.PATCH(req('', 'PATCH', { expectedRevision: 1, name: 'x' }), ctx(id))).status).toBe(403)
    expect((await templateRoute.DELETE(req('', 'DELETE', { expectedRevision: 1 }), ctx(id))).status).toBe(403)
    expect((await duplicateRoute.POST(req('', 'POST', {}), ctx(id))).status).toBe(403)
    expect(await templateRow(id)).toMatchObject({ revision: 1, name: `Template ${tag}` })
  })

  it('images a template uses cannot be deleted or replaced in the media library', async () => {
    await prisma.mediaAsset.create({ data: { name: banner, mimeType: 'image/png', size: 3, data: new Uint8Array([137, 80, 78]) } })
    assets.push(banner)
    const content = marketingTemplate({
      document: { version: 1, blocks: [...text('Body').blocks, { id: 'i', type: 'image', asset: banner, alt: 'Banner' }] },
      card: { title: 'Card', message: 'Text', link: '', image: banner },
    })
    await createTemplate('marketing', content)
    const mediaActor = { actor: admin as unknown as import('@/lib/server-auth').ServerUser, request: req('/api/admin/media', 'DELETE') }
    expect(await media.deleteMediaAssets([banner], mediaActor)).toEqual({ deleted: [], inUse: [] })
    expect(await media.replaceMediaAsset(banner, { mimeType: 'image/png', size: 1, bytes: new Uint8Array([1]) }, mediaActor)).toBe('protected')
    expect(await prisma.mediaAsset.findUnique({ where: { name: banner }, select: { size: true } })).toEqual({ size: 3 })
  })
})
