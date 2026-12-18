import 'server-only'

import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@/generated/prisma/client'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { appendServerAudit } from '@/lib/server-audit'
import { mapDbToServerUser, type ServerUser } from '@/lib/server-auth'
import { lockMediaAssets } from '@/lib/media-asset-store'
import { broadcastBannerMime, BROADCAST_BANNER_MAX_BYTES, BROADCAST_BANNER_PREFIX } from '@/lib/broadcast-banner'
import { validateUploadedImage } from '@/lib/image-upload-validation'
import { mailingCapabilities } from './capabilities'
import { SAVED_MAIL_TRANSACTION, type SavedMailActor } from './draft-store'
import { documentForSend } from './draft-send-model'
import { documentHasText, documentImageAssets, MAIL_LIMITS, parseMailDocument } from './document'
import { allowedDraftAccess, mailNameSchema, mediaAssetNameFromPath, parseMailDraftContent, MAIL_SCENARIOS, SAVED_MAIL_LIMITS, type MailDraftAccess, type MailDraftContent, type MailScenario } from './saved-mail'
import { estimateScheduledAudience, type AudienceDelivery, type ScheduledEstimate } from './scheduled-audience'
import { isScheduledBroadcast, scheduledSnapshot } from './scheduled-content'
import { resolveScheduleTime, scheduleTimeAt } from './scheduled-time'
import type { ScheduleChange, ScheduleCreate, ScheduledAudience, ScheduleTime } from './scheduled-input'

export class ScheduleError extends Error {
  constructor(readonly status: number, readonly code: string, readonly details: Record<string, unknown> = {}) {
    super(code)
  }
}

const deny = (): never => { throw new ScheduleError(404, 'not_found') }
const accessFor = (user: ServerUser) => allowedDraftAccess(mailingCapabilities(user))

export const scheduledAudienceAccess = (audience: ScheduledAudience): MailDraftAccess => isScheduledBroadcast(audience) ? 'marketing_email' : 'notify'

const taskView = { status: true, dueAt: true, resultCode: true, finishedAt: true } as const
const summary = {
  taskId: true, revision: true, name: true, scenario: true, access: true, channels: true, localTime: true,
  timeZone: true, utcOffsetMinutes: true, createdById: true, confirmedById: true, confirmedAt: true,
  updatedAt: true, mailSendId: true, task: { select: taskView },
} as const
const detail = {
  ...summary, snapshotVersion: true, content: true, audience: true, draftId: true, draftRevision: true,
  sharedAssets: { select: { assetName: true } },
  privateImages: { select: { name: true, mimeType: true, size: true } },
} as const
type ScheduledSummary = Prisma.ScheduledMailingGetPayload<{ select: typeof summary }>
type ScheduledDetail = Prisma.ScheduledMailingGetPayload<{ select: typeof detail }>
type ChangedSchedule = { mailing: ScheduledDetail; estimate?: ScheduledEstimate; replayed?: true }

export async function listScheduledMailings(user: ServerUser, after: string | undefined): Promise<{
  mailings: ScheduledSummary[]; next: string | null
}> {
  const rows = await prisma.scheduledMailing.findMany({
    where: { access: { in: accessFor(user) }, ...(after ? { taskId: { gt: after } } : {}) },
    orderBy: { taskId: 'asc' }, take: 51, select: summary,
  })
  return { mailings: rows.slice(0, 50), next: rows.length > 50 ? rows[49].taskId : null }
}

export async function getScheduledMailing(id: string, user: ServerUser): Promise<ScheduledDetail | null> {
  return prisma.scheduledMailing.findFirst({ where: { taskId: id, access: { in: accessFor(user) } }, select: detail })
}

async function currentActor(tx: ExtendedTransactionClient, actor: SavedMailActor): Promise<SavedMailActor> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.user.id} FOR SHARE`
  const row = await tx.user.findUnique({ where: { id: actor.user.id } })
  if (!row || row.mustChangePassword || !mailingCapabilities(mapDbToServerUser(row)).canOpen) {
    throw new ScheduleError(403, 'forbidden')
  }
  return { request: actor.request, user: mapDbToServerUser(row) }
}

async function futureTime(tx: ExtendedTransactionClient, input: ScheduleTime) {
  const result = resolveScheduleTime(input)
  if ('error' in result) throw new ScheduleError(400, result.error, result.offsets ? { offsets: result.offsets } : {})
  const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`
  if (result.dueAt <= now) throw new ScheduleError(400, 'time_in_past')
  return result
}

export function scheduleContent(scenario: MailScenario, raw: unknown, audience: ScheduledAudience): MailDraftContent {
  const parsed = parseMailDraftContent(scenario, raw)
  if (!parsed.ok) throw new ScheduleError(400, parsed.error, { path: parsed.path, reason: parsed.reason })
  const content = parsed.content
  if (content.audience !== null) throw new ScheduleError(400, 'use_schedule_audience')
  const broadcast = isScheduledBroadcast(audience)
  if (broadcast && (scenario !== 'marketing' || content.channel !== 'email' || content.attachments.length)) {
    throw new ScheduleError(400, 'audience_channel_mismatch')
  }
  if (content.channel !== 'app') {
    const doc = parseMailDocument(documentForSend(content.document))
    if (!doc.ok || !documentHasText(doc.doc) || !content.subject.trim()) {
      throw new ScheduleError(400, 'invalid_email_content')
    }
  }
  if (content.channel !== 'email' && (!content.card.title.trim() || !content.card.message.trim())) {
    throw new ScheduleError(400, 'invalid_card_content')
  }
  if (content.card.link && !/^\/(?!\/)[^\\]*$/u.test(content.card.link)) throw new ScheduleError(400, 'invalid_link')
  return content
}

const channelsFor = (channel: MailDraftContent['channel']): ('email' | 'app')[] =>
  channel === 'both' ? ['app', 'email'] : [channel]

async function storeSharedAssets(tx: ExtendedTransactionClient, id: string, content: MailDraftContent) {
  const imageNames = [...new Set([...documentImageAssets(content.document), content.card.image].filter(Boolean))]
  const privateImages = imageNames.length ? await tx.scheduledMailingImage.findMany({
    where: { taskId: id, name: { in: imageNames } }, select: { name: true },
  }) : []
  const publicImages = imageNames.filter(name => !privateImages.some(image => image.name === name))
  const attachments = content.attachments.map(item => mediaAssetNameFromPath(item.path)!)
  const names = [...new Set([...publicImages, ...attachments])]
  const assets = await lockMediaAssets(tx, names)
  if (assets.length !== names.length) throw new ScheduleError(400, 'asset_not_found')
  const byName = new Map(assets.map(asset => [asset.name, asset]))
  if (publicImages.some(name => {
    const asset = byName.get(name)!
    return !broadcastBannerMime(asset.mimeType) || asset.size <= 0 || asset.size > BROADCAST_BANNER_MAX_BYTES
      || !name.endsWith(asset.mimeType === 'image/jpeg' ? '.jpg' : '.png')
  })) throw new ScheduleError(400, 'invalid_image_asset')
  if (attachments.reduce((sum, name) => sum + byName.get(name)!.size, 0) > SAVED_MAIL_LIMITS.attachmentBytes) {
    throw new ScheduleError(400, 'attachments_too_large')
  }
  await tx.scheduledMailingAsset.deleteMany({ where: { taskId: id } })
  if (assets.length) await tx.scheduledMailingAsset.createMany({
    data: assets.map(({ name, ...metadata }) => ({ taskId: id, assetName: name, ...metadata })),
  })
  await tx.scheduledMailingImage.deleteMany({ where: { taskId: id, name: { notIn: imageNames } } })
}

/** Counts the recipients only: the content is checked when the mailing is created, edited and sent. */
export async function previewScheduledAudience(
  input: AudienceDelivery & { scenario: MailScenario; audience: ScheduledAudience }, user: ServerUser,
): Promise<ScheduledEstimate> {
  if (!accessFor(user).includes(scheduledAudienceAccess(input.audience))) throw new ScheduleError(403, 'forbidden')
  if ((input.scenario === 'marketing') !== (input.type === 'promo')) throw new ScheduleError(400, 'invalid_content', { path: 'type' })
  if (isScheduledBroadcast(input.audience) && (input.scenario !== 'marketing' || input.channel !== 'email')) {
    throw new ScheduleError(400, 'audience_channel_mismatch')
  }
  return estimateScheduledAudience(prisma, input.audience, input)
}

async function validateSelection(tx: ExtendedTransactionClient, audience: ScheduledAudience, content: MailDraftContent) {
  const estimate = await estimateScheduledAudience(tx, audience, content)
  if (estimate.overLimit) throw new ScheduleError(400, 'too_many_recipients', { max: SAVED_MAIL_LIMITS.recipients })
  return estimate
}

async function audit(tx: ExtendedTransactionClient, actor: SavedMailActor, id: string, action: string, after: object) {
  await appendServerAudit(tx, actor.request, actor.user, {
    action: 'scheduled_mailing.' + action, entityType: 'scheduled_mailing', entityId: id, after,
  })
}

export async function createScheduledMailing(input: ScheduleCreate, caller: SavedMailActor): Promise<ChangedSchedule> {
  return prisma.$transaction(async tx => {
    const actor = await currentActor(tx, caller)
    const allowed = accessFor(actor.user)
    await tx.$queryRaw`SELECT id FROM "MailDraft" WHERE id = ${input.draftId} FOR UPDATE`
    const access = scheduledAudienceAccess(input.audience)
    if (!allowed.includes(access)) throw new ScheduleError(403, 'forbidden')
    const creationHash = createHash('sha256').update(JSON.stringify([
      input.time.localTime, input.time.utcOffsetMinutes ?? null, input.audience,
    ])).digest('hex')
    const existing = await tx.scheduledMailing.findUnique({
      where: { draftId_draftRevision: { draftId: input.draftId, draftRevision: input.draftRevision } },
      select: { ...detail, creationHash: true },
    })
    if (existing) {
      if (!allowed.includes(existing.access as typeof access)) return deny()
      if (existing.creationHash !== creationHash || existing.createdById !== actor.user.id) {
        throw new ScheduleError(409, 'schedule_create_conflict')
      }
      if (existing.task.status !== 'scheduled' || existing.mailSendId) {
        throw new ScheduleError(409, 'schedule_not_active', {
          taskId: existing.taskId, status: existing.task.status, revision: existing.revision,
        })
      }
      const { creationHash: _hash, ...mailing } = existing
      void _hash
      return { mailing, replayed: true }
    }
    const draft = await tx.mailDraft.findFirst({ where: { id: input.draftId, access: { in: allowed } } })
    if (!draft) return deny()
    if (draft.revision !== input.draftRevision || draft.status !== 'draft') {
      throw new ScheduleError(409, 'draft_conflict', { revision: draft.revision, status: draft.status })
    }
    const scenario = MAIL_SCENARIOS.find(value => value === draft.scenario)
    if (!scenario) throw new ScheduleError(400, 'invalid_scenario')
    const parsed = parseMailDraftContent(scenario, draft.content)
    if (!parsed.ok) throw new ScheduleError(400, parsed.error)
    const content = scheduleContent(scenario, scheduledSnapshot(parsed.content, input.audience), input.audience)
    const estimate = await validateSelection(tx, input.audience, content)
    const { dueAt, ...local } = await futureTime(tx, input.time)
    const task = await tx.scheduledTask.create({ data: { type: 'mailing_send', dueAt, nextAttemptAt: dueAt } })
    await tx.scheduledMailing.create({ data: {
      taskId: task.id, ...local, name: draft.name, scenario, access, channels: channelsFor(content.channel),
      content, audience: input.audience, draftId: draft.id, draftRevision: draft.revision,
      createdById: actor.user.id, confirmedById: actor.user.id, confirmedAt: new Date(), creationHash,
    } })
    await storeSharedAssets(tx, task.id, content)
    await tx.mailDraft.update({ where: { id: draft.id }, data: {
      status: 'scheduled', revision: { increment: 1 }, updatedById: actor.user.id, updatedByName: actor.user.name ?? '',
    } })
    await audit(tx, actor, task.id, 'created', { draftId: draft.id, revision: 1, dueAt, audienceKind: input.audience.kind })
    const mailing = await tx.scheduledMailing.findUniqueOrThrow({ where: { taskId: task.id }, select: detail })
    return { mailing, estimate }
  }, SAVED_MAIL_TRANSACTION)
}

async function lockSchedule(
  tx: ExtendedTransactionClient, id: string, actor: SavedMailActor, expectedRevision: number,
) {
  const allowed = accessFor(actor.user)
  const [locked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM "ScheduledTask" t JOIN "ScheduledMailing" m ON m."taskId" = t.id
    WHERE t.id = ${id}::uuid AND t.type = 'mailing.send' AND m.access = ANY(${allowed}::text[]) FOR UPDATE OF t`
  if (!locked) return deny()
  const current = await tx.scheduledMailing.findFirst({
    where: { taskId: id, access: { in: allowed } }, select: detail,
  })
  if (!current) return deny()
  if (current.revision !== expectedRevision || current.mailSendId || current.snapshotVersion !== 1) {
    throw new ScheduleError(409, 'schedule_conflict', { revision: current.revision, status: current.task.status })
  }
  return current
}

export async function changeScheduledMailing(id: string, change: ScheduleChange, caller: SavedMailActor): Promise<ChangedSchedule> {
  return prisma.$transaction(async tx => {
    const actor = await currentActor(tx, caller)
    const current = await lockSchedule(tx, id, actor, change.expectedRevision)
    const allowedStates = change.action === 'edit' ? ['scheduled'] : ['scheduled', 'missed', 'needs_attention']
    if (!allowedStates.includes(current.task.status)) {
      throw new ScheduleError(409, 'schedule_not_editable', { status: current.task.status })
    }
    const data: Prisma.ScheduledMailingUpdateInput = { revision: { increment: 1 } }
    let estimate: ScheduledEstimate | undefined
    if (change.action === 'edit') {
      const scenario = MAIL_SCENARIOS.find(value => value === current.scenario)
      const name = mailNameSchema.safeParse(change.name.trim())
      if (!scenario || !name.success) throw new ScheduleError(400, 'invalid_mailing')
      const access = scheduledAudienceAccess(change.audience)
      if (!accessFor(actor.user).includes(access)) throw new ScheduleError(403, 'forbidden')
      const content = scheduleContent(scenario, change.content, change.audience)
      estimate = await validateSelection(tx, change.audience, content)
      await storeSharedAssets(tx, id, content)
      Object.assign(data, { name: name.data, access, content, audience: change.audience, channels: channelsFor(content.channel) })
    } else if (change.action === 'reschedule' || change.action === 'send_now') {
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`
      const { dueAt, ...local } = change.action === 'reschedule' ? await futureTime(tx, change.time) : scheduleTimeAt(now)
      await tx.scheduledTask.update({ where: { id }, data: {
        dueAt, nextAttemptAt: dueAt, status: 'scheduled', finishedAt: null, resultCode: null,
      } })
      Object.assign(data, { ...local, confirmedById: actor.user.id, confirmedAt: new Date() })
    } else {
      const restored = await tx.mailDraft.updateMany({
        where: { id: current.draftId, status: 'scheduled', revision: current.draftRevision + 1 },
        data: { status: 'draft', revision: { increment: 1 }, updatedById: actor.user.id, updatedByName: actor.user.name ?? '' },
      })
      if (!restored.count) throw new ScheduleError(409, 'draft_conflict')
      await tx.scheduledTask.update({ where: { id }, data: { status: 'cancelled', finishedAt: new Date(), resultCode: 'cancelled' } })
      await tx.scheduledMailingAsset.deleteMany({ where: { taskId: id } })
      await tx.scheduledMailingImage.deleteMany({ where: { taskId: id } })
      Object.assign(data, { content: Prisma.DbNull, audience: Prisma.DbNull })
    }
    const mailing = await tx.scheduledMailing.update({ where: { taskId: id }, data, select: detail })
    await audit(tx, actor, id, change.action, {
      revision: mailing.revision, dueAt: mailing.task.dueAt, originalActorId: current.createdById,
      confirmedById: mailing.confirmedById,
    })
    return { mailing, estimate }
  }, SAVED_MAIL_TRANSACTION)
}

export async function uploadScheduledImage(
  id: string, expectedRevision: number, bytes: Uint8Array<ArrayBuffer>, declaredMime: string, caller: SavedMailActor,
): Promise<{ name: string; revision: number }> {
  if (!bytes.length || bytes.length > BROADCAST_BANNER_MAX_BYTES) throw new ScheduleError(400, 'file_too_large')
  const mimeType = validateUploadedImage(bytes, declaredMime)
  if (!mimeType || !broadcastBannerMime(mimeType)) throw new ScheduleError(400, 'unsupported_file_type')
  return prisma.$transaction(async tx => {
    const actor = await currentActor(tx, caller)
    const current = await lockSchedule(tx, id, actor, expectedRevision)
    if (current.task.status !== 'scheduled') throw new ScheduleError(409, 'schedule_not_editable')
    if (current.privateImages.length >= MAIL_LIMITS.blocks + 1) throw new ScheduleError(400, 'too_many_images')
    const name = BROADCAST_BANNER_PREFIX + randomUUID() + (mimeType === 'image/png' ? '.png' : '.jpg')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    await tx.scheduledMailingImage.create({ data: { taskId: id, name, mimeType, size: bytes.length, sha256, data: bytes } })
    const { revision } = await tx.scheduledMailing.update({
      where: { taskId: id }, data: { revision: { increment: 1 } }, select: { revision: true },
    })
    await audit(tx, actor, id, 'image_uploaded', { revision, name, size: bytes.length, sha256 })
    return { name, revision }
  }, SAVED_MAIL_TRANSACTION)
}

export async function getScheduledImage(id: string, name: string, user: ServerUser): Promise<{
  mimeType: string; data: Uint8Array<ArrayBuffer>
} | null> {
  return prisma.scheduledMailingImage.findFirst({
    where: { taskId: id, name, mailing: { access: { in: accessFor(user) } } },
    select: { mimeType: true, data: true },
  })
}

/** Verify the persisted link and confirming operator before calling the system reconciliation path. */
export async function getScheduledCampaignForRecovery(taskId: string): Promise<{ sendId: string; originalActorId: string } | null> {
  const match = await prisma.scheduledMailing.findFirst({
    where: { taskId, task: { status: 'running', type: 'mailing_send' }, mailSend: { kind: 'campaign' } },
    select: { confirmedById: true, draftId: true, draftRevision: true, access: true, scenario: true,
      mailSend: { select: { id: true, actorId: true, draftId: true, draftRevision: true, access: true, scenario: true } } },
  })
  const send = match?.mailSend
  if (!match || !send || send.actorId !== match.confirmedById || send.draftId !== match.draftId
    || send.draftRevision !== match.draftRevision + 1 || send.access !== match.access || send.scenario !== match.scenario) return null
  return { sendId: send.id, originalActorId: send.actorId }
}
