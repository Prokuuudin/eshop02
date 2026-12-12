import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'

vi.mock('server-only', () => ({}))

const suite = process.env.ALLOW_MAIL_DRAFT_DB_TESTS === 'isolated-postgres' ? describe : describe.skip
type Plan = Parameters<typeof import('@/lib/mailings/send-store')['createMailSend']>[1]

suite('mail send foundation on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let sends: typeof import('@/lib/mailings/send-store')
  let media: typeof import('@/lib/media-asset-store')
  const actorId = randomUUID()
  const assetName = `mail-send-${actorId}.pdf`
  const bytes = new Uint8Array([37, 80, 68])
  const plan = (patch: Partial<Plan> = {}): Plan => ({
    kind: 'campaign', actorId, actorName: 'Synthetic operator', name: 'Synthetic campaign',
    scenario: 'marketing', access: 'marketing_email', channels: ['email'],
    idempotencyKey: randomUUID(), requestHash: 'a'.repeat(64), ownerToken: randomUUID(),
    audience: { kind: 'manual' },
    content: {
      version: 1, subject: 'Synthetic subject', type: 'promo',
      document: { version: 1, blocks: [{ id: 'b1', type: 'text', content: [{ type: 'paragraph', children: [] }] }] },
      card: { title: '', message: '', image: '', link: '' },
    },
    preview: { html: '<p>Synthetic example</p>', text: 'Synthetic example' },
    attachments: [],
    deliveries: [{ channel: 'email', email: 'synthetic-recipient@example.test' }],
    ...patch,
  })

  beforeAll(async () => {
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'mail send integration tests')
    if (!['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname)) {
      throw new Error('Mail send integration tests require isolated loopback PostgreSQL')
    }
    ;({ prisma } = await import('@/lib/prisma'))
    sends = await import('@/lib/mailings/send-store')
    media = await import('@/lib/media-asset-store')
    await prisma.user.create({
      data: { id: actorId, email: `${actorId}@example.test`, passwordHash: '$2b$12$synthetic', name: 'Synthetic operator', platformRole: 'admin' },
    })
  })

  afterEach(async () => {
    if (!prisma) return
    await prisma.mailDeliveryAttempt.deleteMany({ where: { delivery: { send: { actorId } } } })
    await prisma.mailDelivery.deleteMany({ where: { send: { actorId } } })
    await prisma.mailSendAsset.deleteMany({ where: { send: { actorId } } })
    await prisma.mailSend.deleteMany({ where: { actorId } })
    await prisma.mediaAsset.deleteMany({ where: { name: assetName } })
  })

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: actorId } })
    await prisma?.$disconnect()
  })

  it('refuses to create a dangling account link after a recipient account has gone', async () => {
    const input = plan({ deliveries: [{ channel: 'app', accountId: randomUUID() }] })
    await expect(prisma.$transaction(tx => sends.createMailSend(tx, input))).rejects.toThrow('account_owner_missing')
    expect(await prisma.mailSend.count({ where: { actorId } })).toBe(0)
  })

  it('applies the additive SQL and enforces immutable claims and masked history', async () => {
    const schema = `mail_send_it_${randomUUID().replaceAll('-', '')}`
    const connection = new Client({ connectionString: process.env.DATABASE_URL })
    const migration = readFileSync(new URL('../../prisma/migrations/20261212170000_mail_send_history/migration.sql', import.meta.url), 'utf8')
    await connection.connect()
    try {
      await connection.query(`CREATE SCHEMA "${schema}"`)
      await connection.query(`SET search_path TO "${schema}"`)
      await connection.query('CREATE TABLE "MediaAsset" ("name" TEXT PRIMARY KEY)')
      await connection.query('CREATE TABLE "MailDraft" ("id" TEXT PRIMARY KEY)')
      await connection.query('INSERT INTO "MailDraft" ("id") VALUES ($1)', ['existing'])
      await connection.query(migration)
      expect((await connection.query('SELECT id FROM "MailDraft"')).rows).toEqual([{ id: 'existing' }])

      await connection.query(`
        INSERT INTO "MailSend" ("id", "kind", "actorId", "actorName", "name", "subject",
            "scenario", "access", "channels", "snapshotVersion", "snapshot", "idempotencyKey", "requestHash")
        VALUES ('send', 'campaign', 'admin', 'Synthetic', 'Test', 'Synthetic', 'marketing',
            'marketing_email', '{email}', 1, '{}', 'synthetic-key', repeat('a',64))
      `)
      await expect(connection.query('UPDATE "MailSend" SET "snapshot" = $1 WHERE id = $2', ['{"changed":true}', 'send']))
        .rejects.toMatchObject({ code: '23514' })
      await connection.query('UPDATE "MailSend" SET "status" = $1 WHERE id = $2', ['finished', 'send'])

      const delivery = `
        INSERT INTO "MailDelivery" ("id","sendId","channel","targetKey","emailMask")
        VALUES ('delivery','send','email',$1,$2)`
      const target = randomUUID()
      await expect(connection.query(delivery, [target, 'recipient@example.test']))
        .rejects.toMatchObject({ code: '23514' })
      await connection.query(delivery, [target, '***@example.test'])
      await expect(connection.query('UPDATE "MailDelivery" SET "anonymizedAt" = now() WHERE id = $1', ['delivery']))
        .rejects.toMatchObject({ code: '23514' })
      await connection.query('UPDATE "MailDelivery" SET "emailMask" = NULL, "anonymizedAt" = now() WHERE id = $1', ['delivery'])
      expect((await connection.query('SELECT "targetKey" FROM "MailDelivery"')).rows).toEqual([{ targetKey: target }])
    } finally {
      await connection.query('ROLLBACK')
      await connection.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await connection.end()
    }
  })

  it('records a snapshot and opaque masked slots without persisting the recipient address', async () => {
    const input = plan()
    const id = await prisma.$transaction(tx => sends.createMailSend(tx, input))
    const saved = await prisma.mailSend.findUniqueOrThrow({ where: { id }, include: { deliveries: true } })
    expect(saved.snapshot).toMatchObject({ content: input.content, audience: input.audience, preview: input.preview })
    expect(saved.deliveries).toMatchObject([{ channel: 'email', status: 'pending', emailMask: '***@example.test' }])
    expect(saved.deliveries[0].targetKey).toMatch(/^[a-f0-9-]{36}$/u)
    expect(JSON.stringify(saved)).not.toContain('synthetic-recipient@example.test')
    expect(await prisma.$transaction(tx => sends.findMailSendByKey(tx, actorId, 'campaign', input.idempotencyKey)))
      .toMatchObject({ id, requestHash: input.requestHash })
    expect(await prisma.$transaction(tx => sends.findMailSendByKey(tx, actorId, 'test', input.idempotencyKey)))
      .toBeNull()
  })

  it('allows only one concurrent claim for a key or a draft revision', async () => {
    const sameKey = plan()
    const sameRevision = { id: randomUUID(), revision: 1 }
    for (const [left, right] of [[sameKey, sameKey], [plan({ draft: sameRevision }), plan({ draft: sameRevision })]]) {
      const results = await Promise.allSettled([left, right].map(input =>
        prisma.$transaction(tx => sends.createMailSend(tx, input))))
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'P2002' } })
    }
  })

  it('keeps test sends out of the legacy rollback gate', async () => {
    expect(await sends.legacyCampaignSendingBlocked()).toBe(false)
    await prisma.$transaction(tx => sends.createMailSend(tx, plan({ kind: 'test' })))
    expect(await sends.legacyCampaignSendingBlocked()).toBe(false)
    await prisma.$transaction(tx => sends.createMailSend(tx, plan()))
    expect(await sends.legacyCampaignSendingBlocked()).toBe(true)
  })

  it('rolls back a claim with a missing file and guards referenced file bytes', async () => {
    const input = plan({ attachments: [{ name: assetName, fileName: 'first.pdf' }, { name: assetName, fileName: 'second.pdf' }] })
    await expect(prisma.$transaction(tx => sends.createMailSend(tx, input))).rejects.toThrow('Mail send asset missing')
    expect(await prisma.mailSend.count({ where: { actorId } })).toBe(0)
    await prisma.mediaAsset.create({ data: { name: assetName, mimeType: 'application/pdf', size: bytes.length, data: bytes } })
    const audit = {
      actor: { id: actorId } as import('@/lib/server-auth').ServerUser,
      request: new NextRequest('https://shop.test/api/admin/media'),
    }
    let publish!: () => void
    const commit = new Promise<void>(resolve => { publish = resolve })
    let ready!: () => void
    const claimed = new Promise<void>(resolve => { ready = resolve })
    const claim = prisma.$transaction(async tx => {
      try {
        const id = await sends.createMailSend(tx, input)
        ready()
        await commit
        return id
      } finally {
        ready()
      }
    })
    await claimed
    const replace = media.replaceMediaAsset(assetName, { mimeType: 'application/pdf', size: 2, bytes: new Uint8Array([1, 2]) }, audit)
    publish()
    const id = await claim
    expect(await replace).toBe('in_use')
    expect(await media.deleteMediaAssets([assetName], audit)).toEqual({ deleted: [], inUse: [assetName] })
    const saved = await prisma.mailSend.findUniqueOrThrow({ where: { id }, include: { assets: true } })
    expect(saved.assets).toMatchObject([{ assetName, purpose: 'attachment', sha256: expect.stringMatching(/^[a-f0-9]{64}$/u) }])
    expect(saved.snapshot).toMatchObject({ attachments: input.attachments })
    await expect(prisma.mediaAsset.delete({ where: { name: assetName } })).rejects.toMatchObject({ code: 'P2003' })
  })
})
