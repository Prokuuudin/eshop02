import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'

vi.mock('server-only', () => ({}))

// Drafts and templates of the mailings centre (stage 4) on real PostgreSQL: the conditional
// revision writes under concurrency, access filtering, the copy rule Д1 and the media library's
// refusal to delete or replace attachments a mailing uses (raw SQL over MailDraft and
// UserNotification). Synthetic data only. Run against a disposable DB:
//   ALLOW_MAIL_DRAFT_DB_TESTS=isolated-postgres DATABASE_URL=postgresql://…@127.0.0.1:…/… \
//     npx vitest run --config vitest.integration.config.ts tests/integration/mail-drafts-postgres.integration.test.ts
// CI runs it in the `account-merge-postgres` job against a postgres service container.
const enabled = process.env.ALLOW_MAIL_DRAFT_DB_TESTS === 'isolated-postgres'
const suite = enabled ? describe : describe.skip

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const settledWithin = async (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise.then(() => 'settled', () => 'settled'), sleep(ms).then(() => 'pending')])

const emptyDocument = { version: 1, blocks: [{ id: 'b1', type: 'text', content: [{ type: 'paragraph', children: [] }] }] }
const card = { title: '', message: '', link: '', image: '' }
const content = (patch: Record<string, unknown> = {}) => ({
  version: 1, subject: 'Synthetic', document: emptyDocument, type: 'promo', channel: 'both', audience: null, card, attachments: [], ...patch,
})
const attachment = (name: string, encode = true) => ({
  path: `/api/media/${encode ? encodeURIComponent(name) : name}`, name: 'file.pdf', size: 3, mimeType: 'application/pdf',
})
const BOTH = ['marketing_email', 'notify'] as const
const MARKETING_ONLY = ['marketing_email'] as const

suite('mail drafts and templates on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let drafts: typeof import('@/lib/mailings/draft-store')
  let templates: typeof import('@/lib/mailings/template-store')
  let media: typeof import('@/lib/media-asset-store')
  const tag = randomUUID().slice(0, 8)
  const adminId = `mail-it-admin-${tag}`
  const clientId = `mail-it-client-${tag}`
  const assets: string[] = []
  let actor: { user: import('@/lib/server-auth').ServerUser; request: NextRequest }

  const asset = async (label: string): Promise<string> => {
    const name = `${Date.now()}-${randomUUID().slice(0, 8)}-${label}`
    await prisma.mediaAsset.create({ data: { name, mimeType: 'application/pdf', size: 3, data: new Uint8Array([37, 80, 68]) } })
    assets.push(name)
    return name
  }
  const create = async (patch: Record<string, unknown> = {}, scenario: 'marketing' | 'notification' = 'marketing') => {
    const result = await drafts.createMailDraft({ name: `Draft ${tag}`, scenario, content: content(patch) }, [...BOTH], actor)
    if (!result.ok) throw new Error(`create failed: ${result.error}`)
    return result.value
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'mail drafts integration tests')
    ;({ prisma } = await import('@/lib/prisma'))
    drafts = await import('@/lib/mailings/draft-store')
    templates = await import('@/lib/mailings/template-store')
    media = await import('@/lib/media-asset-store')
    await prisma.user.create({ data: { id: adminId, email: `${adminId}@example.test`, passwordHash: '$2b$12$synthetic', name: 'Synthetic Admin', platformRole: 'admin', updatedAt: new Date() } })
    await prisma.user.create({ data: { id: clientId, email: `${clientId}@example.test`, passwordHash: '$2b$12$synthetic', name: 'Synthetic Client', updatedAt: new Date() } })
    actor = {
      user: { id: adminId, email: `${adminId}@example.test`, name: 'Synthetic Admin', platformRole: 'admin', approvalRequired: false, auditLoggingEnabled: true } as import('@/lib/server-auth').ServerUser,
      request: new NextRequest('http://localhost/api/admin/mailings/drafts', { method: 'POST' }),
    }
  })

  afterEach(async () => {
    await prisma.mailDraft.deleteMany({ where: { createdById: adminId } })
    await prisma.mailTemplate.deleteMany({ where: { createdById: adminId } })
    await prisma.userNotification.deleteMany({ where: { userId: clientId } })
    await prisma.mediaAsset.deleteMany({ where: { name: { in: assets } } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.auditLog.deleteMany({ where: { actorUserId: adminId } })
    await prisma.user.deleteMany({ where: { id: { in: [adminId, clientId] } } })
    await prisma.$disconnect()
  })

  it('creates, saves at the expected revision and refuses a stale one with who saved last', async () => {
    const { id } = await create()
    const saved = await drafts.saveMailDraft(id, { expectedRevision: 1, content: content({ subject: 'Second' }) }, [...BOTH], actor)
    expect(saved).toMatchObject({ ok: true, value: { revision: 2 } })
    const stale = await drafts.saveMailDraft(id, { expectedRevision: 1, content: content({ subject: 'Lost' }) }, [...BOTH], actor)
    expect(stale).toMatchObject({ ok: false, error: 'draft_conflict', revision: 2, updatedByName: 'Synthetic Admin' })
    expect((await drafts.getMailDraft(id, [...BOTH]))?.content.subject).toBe('Second')
  })

  it('lets exactly one of two concurrent saves of the same revision win (Д6)', async () => {
    const { id } = await create()
    const results = await Promise.all(['A', 'B', 'C'].map((subject) =>
      drafts.saveMailDraft(id, { expectedRevision: 1, content: content({ subject }) }, [...BOTH], actor)))
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error)).toEqual(['draft_conflict', 'draft_conflict'])
    const stored = await drafts.getMailDraft(id, [...BOTH])
    expect(stored?.revision).toBe(2)
  })

  it('hides a draft from a caller without its access and refuses to move a draft into it', async () => {
    const notify = await create({ type: 'warning', audience: { kind: 'accounts', userIds: [clientId] } }, 'notification')
    const marketing = await create({ audience: { kind: 'segment', segment: 'vip' } })
    const listed = (await drafts.listMailDrafts([...MARKETING_ONLY])).map((d) => d.id)
    expect(listed).toContain(marketing.id)
    expect(listed).not.toContain(notify.id)
    expect(await drafts.getMailDraft(notify.id, [...MARKETING_ONLY])).toBeNull()
    expect(await drafts.saveMailDraft(notify.id, { expectedRevision: 1, content: content() }, [...MARKETING_ONLY], actor)).toMatchObject({ error: 'not_found' })
    expect(await drafts.deleteMailDraft(notify.id, { expectedRevision: 1 }, [...MARKETING_ONLY], actor)).toMatchObject({ error: 'not_found' })
    expect(await drafts.duplicateMailDraft(notify.id, {}, [...MARKETING_ONLY], actor)).toMatchObject({ error: 'not_found' })
    const moved = await drafts.saveMailDraft(marketing.id, { expectedRevision: 1, content: content({ audience: { kind: 'accounts', userIds: [] } }) }, [...MARKETING_ONLY], actor)
    expect(moved).toMatchObject({ ok: false, error: 'forbidden' })
    const row = await prisma.mailDraft.findUniqueOrThrow({ where: { id: marketing.id } })
    expect([row.access, row.revision]).toEqual(['marketing_email', 1])
  })

  it('never edits or deletes a draft being sent; a sent one is read-only but may be renamed or deleted', async () => {
    const { id } = await create()
    await prisma.mailDraft.update({ where: { id }, data: { status: 'sending' } })
    expect(await drafts.saveMailDraft(id, { expectedRevision: 1, content: content() }, [...BOTH], actor)).toMatchObject({ error: 'draft_not_editable', status: 'sending' })
    expect(await drafts.renameMailDraft(id, { expectedRevision: 1, name: 'x' }, [...BOTH], actor)).toMatchObject({ error: 'draft_not_editable' })
    expect(await drafts.deleteMailDraft(id, { expectedRevision: 1 }, [...BOTH], actor)).toMatchObject({ error: 'draft_not_editable' })
    await prisma.mailDraft.update({ where: { id }, data: { status: 'sent' } })
    expect(await drafts.saveMailDraft(id, { expectedRevision: 1, content: content() }, [...BOTH], actor)).toMatchObject({ error: 'draft_not_editable', status: 'sent' })
    expect(await drafts.renameMailDraft(id, { expectedRevision: 1, name: 'Sent copy' }, [...BOTH], actor)).toMatchObject({ ok: true, value: { revision: 2 } })
    expect(await drafts.deleteMailDraft(id, { expectedRevision: 2 }, [...BOTH], actor)).toMatchObject({ ok: true })
    expect(await prisma.mailDraft.count({ where: { id } })).toBe(0)
  })

  it.each([['partial', null], ['unknown', null], ['sent', { kind: 'manual', emails: ['client@example.test'] }]] as const)(
    'a copy of a %s mailing is a new draft with audience %j (Д1)', async (status, audience) => {
      const { id } = await create({ audience: { kind: 'manual', emails: ['client@example.test'] } })
      await prisma.mailDraft.update({ where: { id }, data: { status } })
      const copy = await drafts.duplicateMailDraft(id, { name: 'Copy' }, [...BOTH], actor)
      if (!copy.ok) throw new Error(copy.error)
      const stored = await drafts.getMailDraft(copy.value.id, [...BOTH])
      expect(stored).toMatchObject({ name: 'Copy', status: 'draft', revision: 1, access: 'marketing_email' })
      expect(stored?.content.audience).toEqual(audience)
    })

  it('audits create, rename, duplicate and delete without content or recipients; autosaves are not audited', async () => {
    const { id } = await create({ audience: { kind: 'manual', emails: ['client@example.test'] } })
    await drafts.saveMailDraft(id, { expectedRevision: 1, content: content({ subject: 'Autosave' }) }, [...BOTH], actor)
    await drafts.renameMailDraft(id, { expectedRevision: 2, name: 'Renamed' }, [...BOTH], actor)
    const copy = await drafts.duplicateMailDraft(id, {}, [...BOTH], actor)
    await drafts.deleteMailDraft(id, { expectedRevision: 3 }, [...BOTH], actor)
    const rows = await prisma.auditLog.findMany({ where: { actorUserId: adminId, entityType: 'mail_draft', entityId: { in: [id, copy.ok ? copy.value.id : ''] } }, orderBy: { sequence: 'asc' } })
    expect(rows.map((row) => row.action)).toEqual(['mail_draft.created', 'mail_draft.renamed', 'mail_draft.duplicated', 'mail_draft.deleted'])
    const serialized = JSON.stringify(rows.map((row) => [row.before, row.after]))
    expect(serialized).not.toContain('client@example.test')
    expect(serialized).not.toContain('Autosave')
  })

  it('refuses to save an attachment that does not exist, writing nothing', async () => {
    const { id } = await create()
    const result = await drafts.saveMailDraft(id, { expectedRevision: 1, content: content({ attachments: [attachment(`missing-${tag}.pdf`)] }) }, [...BOTH], actor)
    expect(result).toMatchObject({ ok: false, error: 'attachment_not_found', names: [`missing-${tag}.pdf`] })
    expect((await prisma.mailDraft.findUniqueOrThrow({ where: { id } })).revision).toBe(1)
  })

  it('the media library keeps a draft attachment (percent-encoded path) until the draft is deleted', async () => {
    const name = await asset('прайс лист.pdf')
    const other = await asset('free.pdf')
    const { id } = await create({ attachments: [attachment(name)] })
    expect((await prisma.mailDraft.findUniqueOrThrow({ where: { id } })).attachmentNames).toEqual([name])

    expect(await media.deleteMediaAssets([name, other], actor_(actor))).toEqual({ deleted: [other], inUse: [name] })
    expect(await media.replaceMediaAsset(name, { mimeType: 'application/pdf', size: 1, bytes: new Uint8Array([1]) }, actor_(actor))).toBe('in_use')
    expect(await prisma.mediaAsset.count({ where: { name } })).toBe(1)

    await drafts.deleteMailDraft(id, { expectedRevision: 1 }, [...BOTH], actor)
    expect(await media.deleteMediaAssets([name], actor_(actor))).toEqual({ deleted: [name], inUse: [] })
  })

  it.each([true, false])('keeps an attachment of a card already sent to an account (encoded path: %s)', async (encode) => {
    const name = await asset('cena saraksts.pdf')
    await prisma.userNotification.create({ data: { userId: clientId, title: 'Synthetic', message: 'Synthetic', attachments: [attachment(name, encode)] } })
    expect(await media.deleteMediaAssets([name], actor_(actor))).toEqual({ deleted: [], inUse: [name] })
    expect(await media.replaceMediaAsset(name, { mimeType: 'application/pdf', size: 1, bytes: new Uint8Array([1]) }, actor_(actor))).toBe('in_use')
  })

  it('a delete waits for a draft save holding the attachment and then keeps the file', async () => {
    const name = await asset('race.pdf')
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let locked!: () => void
    const holding = new Promise<void>((r) => { locked = r })
    const save = prisma.$transaction(async (tx) => {
      expect(await drafts.lockDraftAttachments(tx, [name])).toEqual([])
      await tx.mailDraft.create({ data: { name: 'Race', scenario: 'marketing', access: 'marketing_email', content: content({ attachments: [attachment(name)] }), attachmentNames: [name], createdById: adminId, createdByName: 'Synthetic Admin', updatedById: adminId, updatedByName: 'Synthetic Admin' } })
      locked()
      await gate
    }, { timeout: 20_000 })
    await holding
    const remove = media.deleteMediaAssets([name], actor_(actor))
    expect(await settledWithin(remove, 500)).toBe('pending')
    release()
    await save
    expect(await remove).toEqual({ deleted: [], inUse: [name] })
  })

  it('a draft save after a committed delete reports the attachment as missing', async () => {
    const name = await asset('gone.pdf')
    await media.deleteMediaAssets([name], actor_(actor))
    const result = await drafts.createMailDraft({ name: 'x', scenario: 'marketing', content: content({ attachments: [attachment(name)] }) }, [...BOTH], actor)
    expect(result).toMatchObject({ ok: false, error: 'attachment_not_found' })
  })

  it('templates: conditional revision, kind permission and copies', async () => {
    const tpl = { version: 1, subject: 'T', document: emptyDocument, type: 'info', card }
    expect(await templates.createMailTemplate({ name: 'S', kind: 'service', content: tpl }, ['marketing'], actor)).toMatchObject({ error: 'forbidden' })
    const created = await templates.createMailTemplate({ name: 'S', kind: 'service', content: tpl }, ['marketing', 'service'], actor)
    if (!created.ok) throw new Error(created.error)
    const { id } = created.value
    const results = await Promise.all([1, 2].map(() => templates.saveMailTemplate(id, { expectedRevision: 1, content: tpl }, ['marketing', 'service'], actor)))
    expect(results.map((r) => r.ok).sort()).toEqual([false, true])
    expect(await templates.saveMailTemplate(id, { expectedRevision: 2, content: tpl }, ['marketing'], actor)).toMatchObject({ error: 'forbidden' })
    const copy = await templates.duplicateMailTemplate(id, {}, ['marketing', 'service'], actor)
    expect(copy).toMatchObject({ ok: true, value: { revision: 1 } })
    expect(await templates.deleteMailTemplate(id, { expectedRevision: 1 }, ['marketing', 'service'], actor)).toMatchObject({ error: 'template_conflict', revision: 2 })
    expect(await templates.deleteMailTemplate(id, { expectedRevision: 2 }, ['marketing', 'service'], actor)).toMatchObject({ ok: true })
  })
})

/** The media store's audit context has the same shape as the draft store's actor. */
function actor_(a: { user: import('@/lib/server-auth').ServerUser; request: NextRequest }) {
  return { actor: a.user, request: a.request }
}
