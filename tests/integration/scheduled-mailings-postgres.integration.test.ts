import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import type { Prisma } from '@/generated/prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'

vi.mock('server-only', () => ({}))
const auth = vi.hoisted(() => ({ user: null as import('@/lib/server-auth').ServerUser | null }))
vi.mock('@/lib/server-auth', async (original) => ({
  ...await original<typeof import('@/lib/server-auth')>(),
  requireAdminPermission: vi.fn(async () => auth.user ?? NextResponse.json({ error: 'unauthorized' }, { status: 401 })),
}))

const { smtp, beforeSubmission, beforeSendLock } = vi.hoisted(() => ({ smtp: vi.fn(), beforeSubmission: vi.fn(), beforeSendLock: vi.fn() }))
vi.mock('@/lib/mailer', async (original) => ({
  ...await original<typeof import('@/lib/mailer')>(), sendCampaignEmailOnce: smtp,
}))

vi.mock('@/lib/marketing-suppression', async (original) => {
  const real = await original<typeof import('@/lib/marketing-suppression')>()
  return { ...real, sendMarketingCampaignOnce: async (...args: Parameters<typeof real.sendMarketingCampaignOnce>) => {
    await beforeSubmission()
    return real.sendMarketingCampaignOnce(...args)
  } }
})

vi.mock('@/lib/mailings/send-lock', async (original) => {
  const real = await original<typeof import('@/lib/mailings/send-lock')>()
  return { ...real, withMailSendLock: async (...args: Parameters<typeof real.withMailSendLock>) => {
    await beforeSendLock()
    return real.withMailSendLock(...args)
  } }
})

const { deliveryCheck, beforeDelivery } = vi.hoisted(() => ({ deliveryCheck: vi.fn(), beforeDelivery: vi.fn() }))
vi.mock('@/lib/mailings/campaign', async (original) => {
  const real = await original<typeof import('@/lib/mailings/campaign')>()
  return { ...real, deliverClaimedCampaign: async (
    id, token, jobs, planned, plan, check, audit, journal, shouldStop,
  ): ReturnType<typeof real.deliverClaimedCampaign> => {
    await beforeDelivery()
    return real.deliverClaimedCampaign(id, token, jobs, planned, plan, async () => {
      await check()
      await deliveryCheck()
    }, audit, journal, shouldStop)
  } } satisfies typeof real
})

const suite = process.env.ALLOW_MAIL_DRAFT_DB_TESTS === 'isolated-postgres' ? describe : describe.skip
const text = { id: 'text', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'Synthetic body' }] }] }
const body = {
  version: 1, subject: 'Synthetic subject', document: { version: 1, blocks: [text] }, type: 'promo', channel: 'email',
  audience: null, card: { title: '', message: '', image: '', link: '' }, attachments: [],
}
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
const time = { localTime: '2099-01-15T12:00', utcOffsetMinutes: 120 }
const audience = { kind: 'broadcast_list', list: 'marketing_all' }
const root = 'http://localhost/api/admin/mailings/scheduled'

suite('scheduled mailing HTTP API on isolated PostgreSQL', () => {
  let db: typeof import('@/lib/prisma')['prisma']
  let routes: typeof import('@/app/api/admin/mailings/scheduled/route')
  let item: typeof import('@/app/api/admin/mailings/scheduled/[id]/route')
  let upload: typeof import('@/app/api/admin/mailings/scheduled/[id]/images/route')
  let image: typeof import('@/app/api/admin/mailings/scheduled/[id]/images/[name]/route')
  let publicMedia: typeof import('@/app/api/media/[name]/route')
  let admin: import('@/lib/server-auth').ServerUser
  let other: import('@/lib/server-auth').ServerUser
  const tag = randomUUID()
  const draftIds: string[] = []
  const tasks: string[] = []
  const emails = new Set<string>()
  const userIds: string[] = []
  const sharedAssets: string[] = []
  const get = () => new NextRequest(root)
  const json = (value: object, method = 'POST') => new NextRequest(root, {
    method, body: JSON.stringify(value), headers: { 'content-type': 'application/json' },
  })
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
  const draft = async (content: Prisma.InputJsonValue = body) => {
    const saved = await db.mailDraft.create({
      data: { scenario: 'marketing', access: 'marketing_email', name: 'Synthetic', content, createdByName: admin.name ?? '', updatedByName: admin.name ?? '' },
    })
    draftIds.push(saved.id)
    return saved
  }
  const create = async (draftId: string, selected: object = audience) => {
    const response = await routes.POST(json({ draftId, draftRevision: 1, time, audience: selected }))
    expect(response.status).toBe(200)
    const result = await response.json()
    if (!tasks.includes(result.mailing.taskId)) tasks.push(result.mailing.taskId)
    return result
  }

  beforeAll(async () => {
    const url = process.env.DATABASE_URL
    assertNotProductionDatabaseUrl(url, 'scheduled mailing integration tests')
    if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Loopback PostgreSQL required')
    const pg = new Client({ connectionString: url })
    await pg.connect()
    try {
      // The shared CI job prepares the Prisma shape via db push; install the
      // migration-only guards there. Local upgrade tests apply the entire SQL.
      const existing = await pg.query("SELECT 1 FROM pg_trigger WHERE tgname = 'scheduled_mail_subscriber_identity'")
      if (!existing.rowCount) {
        const sql = readFileSync('prisma/migrations/20261213160000_scheduled_mailings/migration.sql', 'utf8')
        const marker = sql.indexOf('-- Existing consent evidence')
        if (marker < 0) throw new Error('Missing migration guards')
        await pg.query('BEGIN;\n' + sql.slice(marker))
      }
    } finally {
      await pg.end()
    }
    ;({ prisma: db } = await import('@/lib/prisma'))
    const { mapDbToServerUser } = await import('@/lib/server-auth')
    for (const role of ['admin', 'customer'] as const) {
      const row = await db.user.create({
        data: { id: randomUUID(), email: role + '-' + tag + '@example.test', passwordHash: 'synthetic', name: role, platformRole: role },
      })
      userIds.push(row.id)
      if (role === 'admin') admin = mapDbToServerUser(row)
      else other = mapDbToServerUser(row)
    }
    routes = await import('@/app/api/admin/mailings/scheduled/route')
    item = await import('@/app/api/admin/mailings/scheduled/[id]/route')
    upload = await import('@/app/api/admin/mailings/scheduled/[id]/images/route')
    image = await import('@/app/api/admin/mailings/scheduled/[id]/images/[name]/route')
    publicMedia = await import('@/app/api/media/[name]/route')
  })

  beforeEach(() => {
    vi.stubEnv('MAILINGS_SCHEDULING_ENABLED', 'true')
    auth.user = admin
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (!db) return
    await db.scheduledMailingImage.deleteMany({ where: { taskId: { in: tasks } } })
    await db.scheduledMailingAsset.deleteMany({ where: { taskId: { in: tasks } } })
    const linked = await db.scheduledMailing.findMany({ where: { taskId: { in: tasks } }, select: { mailSendId: true } })
    const sendIds = linked.flatMap(row => row.mailSendId ? [row.mailSendId] : [])
    const published = await db.mailSendAsset.findMany({ where: { sendId: { in: sendIds } }, select: { assetName: true } })
    await db.scheduledMailing.deleteMany({ where: { taskId: { in: tasks } } })
    await db.mailDeliveryAttempt.deleteMany({ where: { delivery: { sendId: { in: sendIds } } } })
    await db.mailDelivery.deleteMany({ where: { sendId: { in: sendIds } } })
    await db.mailSendAsset.deleteMany({ where: { sendId: { in: sendIds } } })
    await db.mailSend.deleteMany({ where: { id: { in: sendIds } } })
    sharedAssets.push(...published.map(asset => asset.assetName))
    await db.scheduledTask.deleteMany({ where: { id: { in: tasks } } })
    await db.mailDraft.updateMany({ where: { id: { in: draftIds }, status: 'scheduled' }, data: { status: 'draft' } })
    await db.mailDraft.deleteMany({ where: { id: { in: draftIds } } })
    await db.mediaAsset.deleteMany({ where: { name: { in: sharedAssets } } })
    await db.keyValueSetting.deleteMany({ where: { key: { in: [...emails].flatMap(email =>
      ['newsletter:subscriber:', 'newsletter:pending:', 'marketing:optout:'].map(prefix => prefix + email)) } } })
    await db.user.deleteMany({ where: { id: { in: userIds } } })
    await db.$disconnect()
  })

  it('closes the API by default and enforces session, scenario and live writer permissions', async () => {
    vi.stubEnv('MAILINGS_SCHEDULING_ENABLED', '')
    expect((await routes.GET(get())).status).toBe(404)
    vi.stubEnv('MAILINGS_SCHEDULING_ENABLED', 'true')
    auth.user = null
    expect((await routes.GET(get())).status).toBe(401)
    const { id } = await draft()
    auth.user = admin
    const { mailing } = await create(id)
    auth.user = other
    expect((await item.GET(get(), ctx(mailing.taskId))).status).toBe(404)
    expect((await item.PATCH(json({ action: 'cancel', expectedRevision: 1 }, 'PATCH'), ctx(mailing.taskId))).status).toBe(403)
    auth.user = admin
    await db.user.update({ where: { id: admin.id }, data: { platformRole: 'customer' } })
    try {
      expect((await item.PATCH(json({ action: 'cancel', expectedRevision: 1 }, 'PATCH'), ctx(mailing.taskId))).status).toBe(403)
    } finally {
      await db.user.update({ where: { id: admin.id }, data: { platformRole: 'admin' } })
    }
  })

  it('replays creation, serializes revision changes and restores the original draft on cancellation', async () => {
    const { id } = await draft()
    const { mailing } = await create(id)
    expect(await create(id)).toMatchObject({ replayed: true, mailing: { taskId: mailing.taskId, revision: 1 } })
    expect((await db.mailDraft.findUniqueOrThrow({ where: { id } })).status).toBe('scheduled')
    // Previous application candidates for renaming/deletion still meet the DB guard.
    await expect(db.mailDraft.update({ where: { id }, data: { name: 'Legacy rename' } })).rejects.toThrow()
    await expect(db.mailDraft.delete({ where: { id } })).rejects.toThrow()
    const calls = await Promise.all([
      item.PATCH(json({ action: 'edit', name: 'Edited', expectedRevision: 1, content: body, audience }, 'PATCH'), ctx(mailing.taskId)),
      item.PATCH(json({ action: 'reschedule', expectedRevision: 1, time: { ...time, localTime: '2099-01-16T12:00' } }, 'PATCH'), ctx(mailing.taskId)),
      item.PATCH(json({ action: 'cancel', expectedRevision: 1 }, 'PATCH'), ctx(mailing.taskId)),
      item.PATCH(json({ action: 'send_now', expectedRevision: 1 }, 'PATCH'), ctx(mailing.taskId)),
    ])
    expect(calls.map(response => response.status).sort()).toEqual([200, 409, 409, 409])
    const current = await db.scheduledMailing.findUniqueOrThrow({ where: { taskId: mailing.taskId }, include: { task: true } })
    if (current.task.status !== 'cancelled') {
      expect((await item.PATCH(json({ action: 'cancel', expectedRevision: 2 }, 'PATCH'), ctx(mailing.taskId))).status).toBe(200)
    }
    expect(await db.mailDraft.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'draft', revision: 3 })
    expect(await db.scheduledMailing.findUniqueOrThrow({ where: { taskId: mailing.taskId } })).toMatchObject({ content: null, audience: null, mailSendId: null })
  })

  it('replays a rescheduled mailing at its current revision and due date', async () => {
    const { id } = await draft()
    const { mailing } = await create(id)
    const movedTime = { ...time, localTime: '2099-01-16T12:00' }
    const moved = await item.PATCH(json({ action: 'reschedule', expectedRevision: 1, time: movedTime }, 'PATCH'), ctx(mailing.taskId))
    expect(moved.status).toBe(200)
    expect(await create(id)).toMatchObject({
      replayed: true,
      mailing: {
        taskId: mailing.taskId, revision: 2, localTime: movedTime.localTime,
        task: { status: 'scheduled', dueAt: '2099-01-16T10:00:00.000Z' },
      },
    })
    expect(await db.scheduledMailing.count({ where: { draftId: id } })).toBe(1)
    expect(await db.mailDraft.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'scheduled', revision: 2 })
  })

  it.each(['cancelled', 'missed', 'running', 'finished'] as const)(
    'reports a creation replay for a %s task as a conflict with its current status',
    async status => {
      const { id } = await draft()
      const { mailing } = await create(id)
      if (status === 'cancelled') {
        const cancellation = await item.PATCH(json({ action: 'cancel', expectedRevision: 1 }, 'PATCH'), ctx(mailing.taskId))
        expect(cancellation.status).toBe(200)
      } else {
        await db.scheduledTask.update({ where: { id: mailing.taskId }, data: { status } })
      }
      const replay = await routes.POST(json({ draftId: id, draftRevision: 1, time, audience }))
      expect(replay.status).toBe(409)
      expect(await replay.json()).toEqual({
        error: 'schedule_not_active', taskId: mailing.taskId, status, revision: status === 'cancelled' ? 2 : 1,
      })
      expect(await db.scheduledMailing.count({ where: { draftId: id } })).toBe(1)
      expect(await db.mailDraft.findUniqueOrThrow({ where: { id } })).toMatchObject(
        status === 'cancelled' ? { status: 'draft', revision: 3 } : { status: 'scheduled', revision: 2 },
      )
    },
  )

  it('isolates private images and pins shared materials through an old-release write', async () => {
    const assetName = 'broadcast-banner-' + randomUUID() + '.png'
    sharedAssets.push(assetName)
    await db.mediaAsset.create({ data: { name: assetName, mimeType: 'image/png', data: png, size: png.length } })
    const withImage = (asset: string) => ({ ...body, document: { version: 1, blocks: [text, { id: 'image', type: 'image', asset, alt: 'Synthetic' }] } })
    const { id } = await draft(withImage(assetName))
    const { mailing } = await create(id)
    await expect(db.mediaAsset.update({ where: { name: assetName }, data: { data: new Uint8Array([0]) } })).rejects.toThrow()
    await expect(db.mediaAsset.delete({ where: { name: assetName } })).rejects.toThrow()
    const response = await upload.POST(new NextRequest(root, {
      method: 'POST', headers: { 'content-type': 'image/png', 'x-mailing-revision': '1' }, body: png,
    }), ctx(mailing.taskId))
    expect(response.status).toBe(201)
    const { name, revision } = await response.json()
    const imageContext = { params: Promise.resolve({ id: mailing.taskId, name }) }
    expect((await image.GET(get(), imageContext)).headers.get('Cache-Control')).toBe('private, no-store')
    expect((await publicMedia.GET(get(), { params: Promise.resolve({ name }) })).status).toBe(404)
    const second = await create((await draft()).id)
    const cross = await item.PATCH(json({ action: 'edit', expectedRevision: 1, name: 'Cross', content: withImage(name), audience }, 'PATCH'), ctx(second.mailing.taskId))
    expect(cross.status).toBe(400)
    expect((await item.PATCH(json({ action: 'edit', expectedRevision: revision, name: 'Private', content: withImage(name), audience }, 'PATCH'), ctx(mailing.taskId))).status).toBe(200)
    auth.user = other
    expect((await image.GET(get(), imageContext)).status).toBe(404)
    auth.user = admin
    expect((await item.PATCH(json({ action: 'cancel', expectedRevision: revision + 1 }, 'PATCH'), ctx(mailing.taskId))).status).toBe(200)
    expect((await image.GET(get(), imageContext)).status).toBe(404)
  })

  it('estimates dynamic and manual accounts using live channel settings', async () => {
    const { POST: estimate } = await import('@/app/api/admin/mailings/scheduled/estimate/route')
    await db.user.update({ where: { id: other.id }, data: { notificationsSubscribed: true, notificationChannel: 'app' } })
    const delivery = { scenario: 'notification', type: 'info', channel: 'both' }
    try {
      const manual = await estimate(json({ ...delivery, audience: { kind: 'accounts_manual', ids: [other.id] } }))
      expect(manual.status).toBe(200)
      expect(await manual.json()).toEqual({ estimate: { recipients: 1, app: 1, email: 0, overLimit: false } })
      const all = await estimate(json({ ...delivery, audience: { kind: 'accounts_all' } }))
      expect(all.status).toBe(200)
      expect((await all.json()).estimate.app).toBeGreaterThanOrEqual(1)
      const segment = await estimate(json({ ...delivery, audience: { kind: 'accounts_segment', segment: 'vip' } }))
      expect(segment.status).toBe(200)
    } finally {
      await db.user.update({ where: { id: other.id }, data: { notificationsSubscribed: false } })
    }
  })

  it('counts without the letter, while creating and editing still refuse an unfinished one', async () => {
    const { POST: estimate } = await import('@/app/api/admin/mailings/scheduled/estimate/route')
    const broadcast = { scenario: 'marketing', type: 'promo', channel: 'email', audience }
    const counted = await estimate(json(broadcast))
    expect(counted.status).toBe(200)
    expect((await counted.json()).estimate).toMatchObject({ app: 0, overLimit: false })
    for (const [change, error] of [
      [{ type: 'info' }, 'invalid_content'], [{ scenario: 'notification' }, 'invalid_content'],
      [{ scenario: 'notification', type: 'info' }, 'audience_channel_mismatch'], [{ channel: 'both' }, 'audience_channel_mismatch'],
      [{ content: body }, 'invalid_schedule'], [{ audience: { kind: 'accounts_manual', ids: [] } }, 'invalid_schedule'],
    ] as const) {
      const refused = await estimate(json({ ...broadcast, ...change }))
      expect(refused.status).toBe(400)
      expect((await refused.json()).error).toBe(error)
    }
    const signedIn = auth.user
    auth.user = { ...admin, platformRole: 'customer', teamRole: undefined }
    try {
      expect((await estimate(json(broadcast))).status).toBe(403)
    } finally { auth.user = signedIn }

    const unfinished = { ...body, document: { version: 1, blocks: [text, { id: 'image', type: 'image', asset: '', alt: '' }] } }
    const { id } = await draft(unfinished)
    const refused = await routes.POST(json({ draftId: id, draftRevision: 1, time, audience }))
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'invalid_email_content' })
    expect(await db.scheduledMailing.count({ where: { draftId: id } })).toBe(0)
    const past = await routes.POST(json({ draftId: (await draft()).id, draftRevision: 1, time: { localTime: '2026-01-15T12:00' }, audience }))
    expect(await past.json()).toEqual({ error: 'time_in_past' })
    const { mailing } = await create((await draft()).id)
    const edited = await item.PATCH(json({ action: 'edit', expectedRevision: 1, name: 'Unfinished', content: unfinished, audience }, 'PATCH'), ctx(mailing.taskId))
    expect(edited.status).toBe(400)
  })

  it('requires the persisted chain and confirming operator for recovery, and refuses edits after claim', async () => {
    const { getScheduledCampaignForRecovery } = await import('@/lib/mailings/scheduled-store')
    const { id } = await draft()
    const { mailing } = await create(id)
    const send = await db.mailSend.create({
      data: {
        kind: 'campaign', actorId: other.id, actorName: 'Synthetic', name: 'Synthetic', subject: 'Synthetic',
        scenario: 'marketing', access: 'marketing_email', channels: ['email'], snapshotVersion: 1, snapshot: {},
        draftId: id, draftRevision: 2, idempotencyKey: randomUUID(), requestHash: 'synthetic',
      },
    })
    try {
      expect(await getScheduledCampaignForRecovery(mailing.taskId)).toBeNull()
      await db.scheduledTask.update({ where: { id: mailing.taskId }, data: { status: 'running' } })
      await db.scheduledMailing.update({ where: { taskId: mailing.taskId }, data: { mailSendId: send.id } })
      expect(await getScheduledCampaignForRecovery(mailing.taskId)).toBeNull()
      await db.mailSend.update({ where: { id: send.id }, data: { actorId: admin.id } })
      expect(await getScheduledCampaignForRecovery(mailing.taskId)).toEqual({ sendId: send.id, originalActorId: admin.id })
      expect((await item.PATCH(json({ action: 'cancel', expectedRevision: 1 }, 'PATCH'), ctx(mailing.taskId))).status).toBe(409)
    } finally {
      await db.scheduledMailing.update({ where: { taskId: mailing.taskId }, data: { mailSendId: null } })
      await db.mailSend.delete({ where: { id: send.id } })
    }
  })

  it('keeps a fixed subscription selection empty after unsubscribe and re-confirmation at the same email', async () => {
    const email = 'schedule-' + tag + '@example.test'
    emails.add(email)
    const { confirmNewsletterSignup, unsubscribeFromMarketing } = await import('@/lib/newsletter-store')
    const { getScheduledSubscriptions } = await import('@/lib/admin/broadcast-audience')
    const confirm = async () => {
      const token = randomUUID()
      const now = new Date()
      await db.keyValueSetting.create({ data: { key: 'newsletter:pending:' + email, value: {
        email, tokenHash: createHash('sha256').update(token).digest('hex'),
        requestedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 60_000).toISOString(),
      } } })
      expect(await confirmNewsletterSignup(email, token, now)).toBe('confirmed')
      const rows = await getScheduledSubscriptions(db, { search: email, take: 2 })
      expect(rows).toHaveLength(1)
      return rows[0].id
    }
    const original = await confirm()
    const fixed = { kind: 'subscribers_manual', ids: [original] }
    const result = await create((await draft()).id, fixed)
    expect(result.estimate).toMatchObject({ recipients: 1, email: 1 })
    await unsubscribeFromMarketing(email)
    expect(await getScheduledSubscriptions(db, { ids: [original] })).toEqual([])
    const renewed = await confirm()
    expect(renewed).not.toBe(original)
    expect(await getScheduledSubscriptions(db, { ids: [original] })).toEqual([])
    expect(await getScheduledSubscriptions(db, { ids: [renewed] })).toEqual([{ id: renewed, address: email }])
    const after = await item.GET(get(), ctx(result.mailing.taskId))
    expect((await after.json()).mailing.audience).toEqual(fixed)
  })
  describe('scheduled executor', () => {
    beforeEach(async () => {
      await db.scheduledTask.updateMany({ where: { id: { in: tasks } }, data: { status: 'finished' } })
      smtp.mockReset().mockResolvedValue('smtp_accepted')
      beforeSubmission.mockReset()
      beforeSendLock.mockReset()
      beforeDelivery.mockReset()
      deliveryCheck.mockReset()
      vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://shop.example.test')
    })

    const seedSubscriber = async () => {
      const email = 'worker-' + randomUUID() + '@example.test'
      emails.add(email)
      const row = await db.keyValueSetting.create({ data: {
        key: 'newsletter:subscriber:' + email, value: { method: 'synthetic', consentAt: new Date().toISOString() },
      } })
      return { id: row.subscriptionInstanceId!, email }
    }

    const sendNow = async (id: string, expectedRevision = 1) => {
      const reply = await item.PATCH(json({ action: 'send_now', expectedRevision }, 'PATCH'), ctx(id))
      expect(reply.status).toBe(200)
      return (await reply.json()).mailing
    }

    it('sends from a single task despite parallel passes, using the audience at execution and publishing only then', async () => {
      const { runScheduledMailings } = await import('@/lib/mailings/scheduled-worker')
      const { id } = await draft()
      const { mailing } = await create(id)
      const reply = await upload.POST(new NextRequest(root, {
        method: 'POST', headers: { 'content-type': 'image/png', 'x-mailing-revision': '1' }, body: png,
      }), ctx(mailing.taskId))
      expect(reply.status).toBe(201)
      const { name, revision } = await reply.json()
      const content = { ...body, document: { version: 1, blocks: [text, { id: 'hero', type: 'image', asset: name, alt: 'Synthetic' }] } }
      expect((await item.PATCH(json({ action: 'edit', name: 'Worker test', expectedRevision: revision, content, audience }, 'PATCH'), ctx(mailing.taskId))).status).toBe(200)
      expect(await db.mediaAsset.findUnique({ where: { name } })).toBeNull()
      const fresh = await seedSubscriber()
      await sendNow(mailing.taskId, revision + 1)
      const runs = await Promise.all([runScheduledMailings(), runScheduledMailings()])
      expect(runs.map(run => run.result).sort()).toEqual(['busy', 'completed'])
      const record = await db.scheduledMailing.findUniqueOrThrow({ where: { taskId: mailing.taskId }, include: { mailSend: true } })
      expect(record.mailSend).toMatchObject({ status: 'finished', actorId: admin.id, draftRevision: 2 })
      expect(smtp.mock.calls.filter(call => call[0] === fresh.email)).toHaveLength(1)
      expect(await db.mediaAsset.findUnique({ where: { name } })).not.toBeNull()
      await db.scheduledTask.update({ where: { id: mailing.taskId }, data: { status: 'running', finishedAt: null } })
      expect(await runScheduledMailings()).toMatchObject({ result: 'completed', taskId: mailing.taskId })
      expect(smtp.mock.calls.filter(call => call[0] === fresh.email)).toHaveLength(1)
      expect(await runScheduledMailings()).toMatchObject({ result: 'idle' })
    }, 30_000)

    it('marks overdue work missed, retries an abandoned pre-send claim, and denies a revoked operator', async () => {
      const { runScheduledMailings } = await import('@/lib/mailings/scheduled-worker')
      const target = await seedSubscriber()
      const fixed = { kind: 'subscribers_manual', ids: [target.id] }
      const expired = (await create((await draft()).id, fixed)).mailing.taskId
      const old = new Date(Date.now() - 31 * 60_000)
      await db.scheduledTask.update({ where: { id: expired }, data: { dueAt: old, nextAttemptAt: old } })
      expect(await runScheduledMailings()).toMatchObject({ result: 'missed', taskId: expired })
      const abandoned = (await create((await draft()).id, fixed)).mailing.taskId
      await sendNow(abandoned)
      await db.scheduledTask.update({ where: { id: abandoned }, data: { status: 'running', ownerToken: randomUUID(), generation: 1 } })
      expect(await runScheduledMailings()).toMatchObject({ result: 'retry_1', taskId: abandoned, generation: 2 })
      await db.scheduledTask.update({ where: { id: abandoned }, data: { nextAttemptAt: new Date() } })
      await db.user.update({ where: { id: admin.id }, data: { platformRole: 'customer' } })
      try {
        expect(await runScheduledMailings()).toMatchObject({ result: 'operator_forbidden', taskId: abandoned })
      } finally {
        await db.user.update({ where: { id: admin.id }, data: { platformRole: 'admin' } })
      }
      expect(smtp).not.toHaveBeenCalled()
      expect(await db.scheduledMailing.findUniqueOrThrow({ where: { taskId: abandoned } })).toMatchObject({ mailSendId: null })
    })

    it('rechecks the operator after claiming but before creating MailSend', async () => {
      const { runScheduledMailings } = await import('@/lib/mailings/scheduled-worker')
      const target = await seedSubscriber()
      const { mailing } = await create((await draft()).id, { kind: 'subscribers_manual', ids: [target.id] })
      await sendNow(mailing.taskId)
      beforeSendLock.mockImplementationOnce(async () => {
        await db.user.update({ where: { id: admin.id }, data: { platformRole: 'customer' } })
      })
      try {
        expect(await runScheduledMailings()).toMatchObject({ result: 'operator_forbidden', taskId: mailing.taskId, generation: 1 })
      } finally {
        await db.user.update({ where: { id: admin.id }, data: { platformRole: 'admin' } })
      }
      expect(await db.scheduledMailing.findUniqueOrThrow({ where: { taskId: mailing.taskId } })).toMatchObject({ mailSendId: null })
      expect(smtp).not.toHaveBeenCalled()
    })

    it('skips a task held by a concurrent editor and leaves a cancelled task untouched', async () => {
      const { runScheduledMailings } = await import('@/lib/mailings/scheduled-worker')
      const target = await seedSubscriber()
      const { mailing } = await create((await draft()).id, { kind: 'subscribers_manual', ids: [target.id] })
      await sendNow(mailing.taskId)
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "ScheduledTask" WHERE id = ${mailing.taskId}::uuid FOR UPDATE`
        expect(await runScheduledMailings()).toMatchObject({ result: 'idle' })
      })
      expect((await item.PATCH(json({ action: 'cancel', expectedRevision: 2 }, 'PATCH'), ctx(mailing.taskId))).status).toBe(200)
      expect(await runScheduledMailings()).toMatchObject({ result: 'idle' })
      expect(smtp).not.toHaveBeenCalled()
    })

    it('stops starting deliveries at the soft limit and records the remaining delivery', async () => {
      const { runScheduledMailings, SCHEDULED_MAILING_BUDGET } = await import('@/lib/mailings/scheduled-worker')
      const targets = await Promise.all([seedSubscriber(), seedSubscriber()])
      const { mailing } = await create((await draft()).id, { kind: 'subscribers_manual', ids: targets.map(target => target.id) })
      const clock = Date.now.bind(Date)
      await sendNow(mailing.taskId)
      const time = vi.spyOn(Date, 'now')
      smtp.mockImplementationOnce(() => {
        time.mockImplementation(() => clock() + SCHEDULED_MAILING_BUDGET.softMs)
        return 'smtp_accepted'
      })
      try {
        expect(await runScheduledMailings()).toMatchObject({ result: 'completed', emailAccepted: 1 })
      } finally {
        time.mockRestore()
      }
      const saved = await db.scheduledMailing.findUniqueOrThrow({ where: { taskId: mailing.taskId } })
      expect(await db.mailDelivery.count({ where: { sendId: saved.mailSendId!, status: 'not_started', reason: 'time_budget' } })).toBe(1)
      expect(smtp).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['after MailSend', false, 0],
      ['after MailSend with ScheduleError', false, 0],
      ['after an SMTP attempt was recorded', true, 0],
      ['after SMTP accepted the message', true, 1],
    ] as const)('recovers an ordinary exception %s without sending again', async (point, attempted, calls) => {
      const { runScheduledMailings } = await import('@/lib/mailings/scheduled-worker')
      const { ScheduleError } = await import('@/lib/mailings/scheduled-store')
      const target = await seedSubscriber()
      const { id } = await draft()
      const { mailing } = await create(id, { kind: 'subscribers_manual', ids: [target.id] })
      await sendNow(mailing.taskId)
      const error = point === 'after MailSend with ScheduleError'
        ? new ScheduleError(400, 'synthetic_delivery_error') : new Error('synthetic_delivery_error')
      const interruptChecks = () => { deliveryCheck.mockRejectedValue(error) }
      if (!attempted) beforeDelivery.mockRejectedValueOnce(error)
      else if (!calls) beforeSubmission.mockImplementationOnce(interruptChecks)
      else smtp.mockImplementationOnce(() => { interruptChecks(); return 'smtp_accepted' })

      expect(await runScheduledMailings()).toMatchObject({ result: 'recovery_needed', taskId: mailing.taskId, generation: 1 })
      const running = await db.scheduledMailing.findUniqueOrThrow({
        where: { taskId: mailing.taskId }, include: { task: true, mailSend: true },
      })
      expect(running.task).toMatchObject({ status: 'running', generation: 1, ownerToken: expect.any(String), resultCode: null })
      expect(running.mailSend).toMatchObject({ status: 'running', ownerToken: expect.any(String) })
      const sendId = running.mailSend!.id
      const attempts = await db.mailDeliveryAttempt.findMany({ where: { delivery: { sendId } } })
      expect(attempts.map(attempt => attempt.outcome)).toEqual(attempted ? [null] : [])
      expect(smtp).toHaveBeenCalledTimes(calls)

      expect(await runScheduledMailings()).toMatchObject({
        result: 'interrupted', taskId: mailing.taskId, generation: 2, emailUnknown: attempted ? 1 : 0,
      })
      expect(await db.scheduledTask.findUniqueOrThrow({ where: { id: mailing.taskId } })).toMatchObject({
        status: 'finished', resultCode: 'interrupted', generation: 2, ownerToken: null,
      })
      expect(await db.mailSend.findUniqueOrThrow({ where: { id: sendId } })).toMatchObject({ status: 'interrupted', ownerToken: null })
      expect(await db.mailDelivery.findFirstOrThrow({ where: { sendId } })).toMatchObject({
        status: attempted ? 'smtp_unknown' : 'not_started',
      })
      expect(await db.mailSend.count({ where: { draftId: id } })).toBe(1)
      expect(await runScheduledMailings()).toMatchObject({ result: 'idle' })
      expect(smtp).toHaveBeenCalledTimes(calls)
    })

    it.each(['before', 'after'] as const)('reconciles loss of the advisory session %s SMTP without retrying', async point => {
      const { runScheduledMailings } = await import('@/lib/mailings/scheduled-worker')
      const target = await seedSubscriber()
      const { mailing } = await create((await draft()).id, { kind: 'subscribers_manual', ids: [target.id] })
      await sendNow(mailing.taskId)
      const loseSession = async () => {
        await db.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory'
          AND classid = 602521 AND granted AND pid <> pg_backend_pid()`
        return 'smtp_accepted'
      }
      if (point === 'before') beforeSubmission.mockImplementationOnce(loseSession)
      else smtp.mockImplementationOnce(loseSession)
      await expect(runScheduledMailings()).rejects.toThrow()
      expect(await db.scheduledTask.findUniqueOrThrow({ where: { id: mailing.taskId } })).toMatchObject({
        status: 'running', generation: 1, ownerToken: expect.any(String), resultCode: null,
      })
      expect(await runScheduledMailings()).toMatchObject({ result: 'interrupted', emailUnknown: 1 })
      expect(await runScheduledMailings()).toMatchObject({ result: 'idle' })
      expect(smtp).toHaveBeenCalledTimes(point === 'before' ? 0 : 1)
    }, 30_000)

    it('finishes 500 email deliveries within the local preparation and pass budgets', async () => {
      const { runScheduledMailings, SCHEDULED_MAILING_BUDGET } = await import('@/lib/mailings/scheduled-worker')
      const users = Array.from({ length: 500 }, (_, i) => ({
        id: 'worker-cap-' + tag + '-' + i, email: 'account-cap-' + i + '-' + tag + '@example.test',
        passwordHash: 'synthetic', name: 'Synthetic', platformRole: 'customer', marketingConsent: true,
      }))
      userIds.push(...users.map(row => row.id))
      await db.user.createMany({ data: users })
      const fixed = { kind: 'accounts_manual', ids: users.map(row => row.id) }
      const { mailing } = await create((await draft()).id, fixed)
      await sendNow(mailing.taskId)
      const start = Date.now()
      try {
        expect(await runScheduledMailings()).toMatchObject({ result: 'completed', plannedJobs: 1000, emailAccepted: 500 })
        expect(smtp).toHaveBeenCalledTimes(500)
        expect(Date.now() - start).toBeLessThan(SCHEDULED_MAILING_BUDGET.softMs)
      } finally {
        await db.user.updateMany({ where: { id: { in: users.map(row => row.id) } }, data: { marketingConsent: false } })
      }
    }, 90_000)

    it('refuses a dynamic audience above 500 before claiming MailSend', async () => {
      const { runScheduledMailings } = await import('@/lib/mailings/scheduled-worker')
      const { mailing } = await create((await draft()).id)
      const addresses = Array.from({ length: 501 }, (_, i) => 'cap-' + i + '-' + tag + '@example.test')
      for (const address of addresses) emails.add(address)
      try {
        await db.keyValueSetting.createMany({ data: addresses.map(email => ({
          key: 'newsletter:subscriber:' + email, value: { method: 'synthetic' },
        })) })
        await sendNow(mailing.taskId)
        expect(await runScheduledMailings()).toMatchObject({ result: 'too_many_recipients' })
        expect(smtp).not.toHaveBeenCalled()
        expect(await db.scheduledMailing.findUniqueOrThrow({ where: { taskId: mailing.taskId } })).toMatchObject({ mailSendId: null })
      } finally {
        await db.keyValueSetting.deleteMany({ where: { key: { in: addresses.map(email => 'newsletter:subscriber:' + email) } } })
      }
    }, 30_000)
  })

})
