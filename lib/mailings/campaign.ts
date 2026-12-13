import 'server-only'

import { createHash, randomUUID } from 'node:crypto'
import type { NextRequest } from 'next/server'
import type { MailDeliveryChannel, MailDeliveryStatus, MailSendKind, Prisma } from '@/generated/prisma/client'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { appendServerAudit, type ServerAuditInput } from '@/lib/server-audit'
import type { ServerUser } from '@/lib/server-auth'
import { invitationBatchId } from '@/lib/invitation-dispatch'
import type { CampaignEmailResult } from '@/lib/mailer'
import type { CampaignSubmission } from '@/lib/marketing-suppression'
import type { DraftSendRef } from './draft-send'
import { SAVED_MAIL_TRANSACTION } from './draft-store'
import { createMailSend, findMailSendByKey, type MailSendPlan, type PlannedDelivery } from './send-store'
import { withMailSendLock } from './send-lock'

export type CampaignGroup = { channel: MailDeliveryChannel; status: MailDeliveryStatus; reason: string | null; count: number }
type EmailJob = PlannedDelivery & {
  channel: 'email'
  eligible?: () => Promise<string | null>
  submit?: (correlationId: string, check: () => Promise<void>) => Promise<CampaignSubmission>
}
type AppJob = PlannedDelivery & {
  channel: 'app'
  create?: (tx: ExtendedTransactionClient) => Promise<{ notificationId: string } | { reason: string }>
}
export type CampaignJob = EmailJob | AppJob
type Actor = { request: NextRequest; user: ServerUser }
type CampaignRequest = Actor & { key: string; hash: string; kind: MailSendKind }
type Result = { status: number; body: Record<string, unknown> }
export type CampaignPlan = Pick<MailSendPlan, 'scenario' | 'access' | 'channels' | 'audience' | 'content' | 'preview' | 'attachments'> & {
  draft?: DraftSendRef | null
  jobs: CampaignJob[]
  concurrency?: number
  response: (groups: CampaignGroup[]) => Prisma.InputJsonObject
  /** Refusal checked inside the claim transaction, after the replay lookup (stage 5c test limits). */
  guard?: (tx: ExtendedTransactionClient) => Promise<Result | null>
}

export type CampaignPreparationFailure = Result & { kind: 'failure' }
export type CampaignPreparation =
  | CampaignPreparationFailure
  | { kind: 'ready'; plan: CampaignPlan }

export function rejectCampaign(status: number, body: Record<string, unknown>): CampaignPreparationFailure {
  return { kind: 'failure', status, body }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex')

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return '{' + Object.keys(obj).sort().map(key => JSON.stringify(key) + ':' + canonical(obj[key])).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

export function readCampaignRequest(actor: Actor, route: 'broadcast' | 'accounts' | 'test', body: unknown): CampaignRequest | null {
  const key = actor.request.headers.get('idempotency-key')
  if (!key || !/^[A-Za-z0-9._:-]{8,128}$/u.test(key)) return null
  return { ...actor, key: hash(key), hash: hash(canonical([route, body])), kind: route === 'test' ? 'test' : 'campaign' }
}

export async function replayCampaign(attempt: CampaignRequest, legacyBroadcast = false): Promise<Result | null> {
  const existing = await findMailSendByKey(prisma, attempt.user.id, attempt.kind, attempt.key)
  if (existing) {
    if (existing.requestHash !== attempt.hash) return { status: 409, body: { error: 'idempotency_conflict' } }
    if (existing.status === 'running') return { status: 409, body: { error: 'in_progress', sendId: existing.id } }
    const totals = (existing.totals ?? {}) as { response?: Record<string, unknown> }
    if (existing.status === 'interrupted') return { status: 409, body: { error: 'mail_send_interrupted', sendId: existing.id } }
    return { status: 200, body: { ...totals.response, ok: true, replayed: true, sendId: existing.id } }
  }
  if (!legacyBroadcast || attempt.kind !== 'campaign') return null
  const old = await prisma.auditLog.findFirst({
    where: {
      actorUserId: attempt.user.id,
      requestId: invitationBatchId(attempt.request, attempt.user.id, 'broadcast'),
      entityType: 'broadcast', action: { in: ['broadcast.prepared', 'broadcast.delivery_recorded'] },
    },
    orderBy: { sequence: 'desc' },
    select: { action: true, after: true },
  })
  if (!old) return null
  if (old.action === 'broadcast.prepared') return { status: 409, body: { error: 'mail_send_outcome_unknown' } }
  const after = old.after as Record<string, unknown> | null
  return { status: 200, body: {
    ok: true, replayed: true, failedEmails: [],
    ...Object.fromEntries(['sent', 'failed', 'skipped', 'optedOut', 'noConsent']
      .filter(key => typeof after?.[key] === 'number').map(key => [key, after?.[key]])),
  } }
}

export function countCampaign(groups: CampaignGroup[], channel: MailDeliveryChannel, statuses: MailDeliveryStatus[], reason?: string): number {
  return groups.filter(group => group.channel === channel && statuses.includes(group.status)
    && (reason === undefined || group.reason === reason)).reduce((count, group) => count + group.count, 0)
}

async function owned(tx: ExtendedTransactionClient, id: string, token: string): Promise<void> {
  const changed = await tx.mailSend.updateMany({
    where: { id, ownerToken: token, status: 'running' },
    data: { heartbeatAt: new Date() },
  })
  if (!changed.count) throw new Error('mail_send_ownership_lost')
}

export async function campaignGroups(tx: ExtendedTransactionClient, id: string): Promise<CampaignGroup[]> {
  const groups = await tx.mailDelivery.groupBy({ by: ['channel', 'status', 'reason'], where: { sendId: id }, _count: { _all: true } })
  return groups.map(({ channel, status, reason, _count }) => ({ channel, status, reason, count: _count._all }))
}

export async function finishCampaignDraft(
  tx: ExtendedTransactionClient, draft: DraftSendRef | null | undefined, groups: CampaignGroup[], keepClosed = false,
): Promise<(DraftSendRef & { status: 'unknown' | 'partial' | 'sent' | 'draft' | 'finished' }) | null> {
  if (!draft) return null
  const unknown = groups.some(group => group.status === 'smtp_unknown')
  const delivered = groups.some(group => group.status === 'smtp_accepted' || group.status === 'app_created')
  const losses = groups.some(group => group.status === 'failed_confirmed' || group.status === 'not_started')
  const status = unknown ? 'unknown' : delivered ? (losses ? 'partial' : 'sent') : keepClosed ? 'finished' : 'draft'
  const result = await tx.mailDraft.updateMany({
    where: { id: draft.id, status: 'sending', revision: draft.revision + 1 },
    data: { status, revision: { increment: 1 }, sendResult: { groups }, ...(status !== 'draft' ? { sentAt: new Date() } : {}) },
  })
  return result.count ? { id: draft.id, status, revision: draft.revision + 2 } : null
}

async function runJob(
  job: CampaignJob, deliveryId: string, id: string, token: string, check: () => Promise<void>,
): Promise<void> {
  if (job.excludedReason) return
  await check()
  const correlationId = randomUUID()
  if (job.channel === 'app') {
    if (!job.create) throw new Error('missing_app_job')
    const create = job.create
    await prisma.$transaction(async tx => {
      await owned(tx, id, token)
      const result = await create(tx)
      const finishedAt = new Date()
      if ('reason' in result) {
        await tx.mailDelivery.update({ where: { id: deliveryId }, data: { status: 'skipped', reason: result.reason, finishedAt } })
        return
      }
      await tx.mailDeliveryAttempt.create({ data: { deliveryId, number: 1, correlationId, outcome: 'app_created', finishedAt } })
      await tx.mailDelivery.update({ where: { id: deliveryId }, data: { status: 'app_created', notificationId: result.notificationId, finishedAt } })
    }, SAVED_MAIL_TRANSACTION)
    return
  }
  if (!job.submit) throw new Error('missing_email_job')
  await check()
  await prisma.$transaction(async tx => {
    await owned(tx, id, token)
    const startedAt = new Date()
    await tx.mailDelivery.update({ where: { id: deliveryId }, data: { status: 'started', startedAt } })
    await tx.mailDeliveryAttempt.create({ data: { deliveryId, number: 1, correlationId, startedAt } })
  })
  await check()
  let outcome: CampaignEmailResult = 'not_started'
  let reason: string | null = null
  try {
    reason = await job.eligible?.() ?? null
    if (!reason) {
      const submitted = await job.submit(correlationId, check).catch(() => 'smtp_unknown' as const)
      if (submitted === 'suppressed' || submitted === 'no_consent' || submitted === 'invitation_suppressed') reason = submitted
      else outcome = submitted
    }
  } catch {
    // The eligibility lookup failed before the transport was called.
  }
  await check()
  await prisma.$transaction(async tx => {
    await owned(tx, id, token)
    const finishedAt = new Date()
    await tx.mailDeliveryAttempt.update({
      where: { correlationId },
      data: {
        outcome: outcome === 'not_started' ? 'failed_confirmed' : outcome, finishedAt,
        ...(outcome === 'not_started' ? { errorCode: 'smtp_not_called' } : {}),
      },
    })
    await tx.mailDelivery.update({ where: { id: deliveryId }, data: { status: reason ? 'skipped' : outcome, reason, finishedAt } })
  })
}

export async function executeCampaign(attempt: CampaignRequest, plan: CampaignPlan): Promise<Result> {
  const id = randomUUID()
  const ownerToken = randomUUID()
  // A test letter (stage 5c) has its own audit actions, apart from campaigns.
  const journal = attempt.kind === 'test' ? 'mail_test' : 'mail_send'
  const { jobs, planned } = campaignDeliveryPlan(plan.jobs)
  const result = await withMailSendLock(id, async check => {
    const claim = await prisma.$transaction(async tx => {
      // Serializes idempotency lookup and claim, including a request whose draft changed meanwhile.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(602520, hashtext(${attempt.user.id + ':' + attempt.key}))`
      if (await findMailSendByKey(tx, attempt.user.id, attempt.kind, attempt.key)) return 'replay'
      const refused = await plan.guard?.(tx)
      if (refused) return refused
      let name = plan.content.subject
      if (plan.draft) {
        const draft = await tx.mailDraft.updateMany({
          where: { id: plan.draft.id, revision: plan.draft.revision, status: 'draft', access: plan.access, scenario: plan.scenario },
          data: { status: 'sending', revision: { increment: 1 }, updatedById: attempt.user.id },
        })
        if (!draft.count) return 'draft_conflict'
        name = (await tx.mailDraft.findUniqueOrThrow({ where: { id: plan.draft.id }, select: { name: true } })).name.trim() || name
      }
      await createMailSend(tx, {
        ...plan, id, kind: attempt.kind, actorId: attempt.user.id, actorName: attempt.user.name?.trim() || '—',
        name, idempotencyKey: attempt.key, requestHash: attempt.hash, ownerToken, draft: plan.draft ?? undefined, deliveries: jobs,
        totals: { planned },
      })
      await appendServerAudit(tx, attempt.request, attempt.user, {
        action: `${journal}.started`, entityType: 'mail_send', entityId: id,
        after: { ...(plan.draft ? { draftId: plan.draft.id } : {}), count: jobs.length },
      })
      return 'created'
    }, SAVED_MAIL_TRANSACTION)
    if (typeof claim === 'object') return claim
    if (claim === 'replay') return await replayCampaign(attempt) ?? { status: 409, body: { error: 'in_progress' } }
    if (claim === 'draft_conflict') return { status: 409, body: { error: 'draft_conflict' } }
    return deliverClaimedCampaign(id, ownerToken, jobs, planned, plan, check,
      (tx, input) => appendServerAudit(tx, attempt.request, attempt.user, input), journal)
  })
  return result ?? { status: 409, body: { error: 'in_progress' } }
}


export function campaignDeliveryPlan(source: CampaignJob[]): {
  jobs: Array<CampaignJob & { targetKey: string }>; planned: Array<{ channel: MailDeliveryChannel; planned: number; excluded: number }>
} {
  const jobs = source.map(job => ({ ...job, targetKey: randomUUID() }))
  const planned = (['app', 'email'] as const).map(channel => {
    const units = jobs.filter(job => job.channel === channel)
    const excluded = units.filter(job => job.excludedReason).length
    return { channel, planned: units.length - excluded, excluded }
  })
  return { jobs, planned }
}

/** Deliver a durably claimed send while holding its original session lock. */
export async function deliverClaimedCampaign(
  id: string, ownerToken: string,
  jobs: ReturnType<typeof campaignDeliveryPlan>['jobs'], planned: ReturnType<typeof campaignDeliveryPlan>['planned'],
  plan: CampaignPlan, check: () => Promise<void>,
  audit: (tx: ExtendedTransactionClient, input: ServerAuditInput) => Promise<void>,
  journal = 'mail_send', shouldStop?: () => boolean,
): Promise<Result> {
  const persisted = await prisma.mailDelivery.findMany({ where: { sendId: id }, select: { id: true, targetKey: true } })
  const deliveryIds = new Map(persisted.map(row => [row.targetKey, row.id]))
  const concurrency = plan.concurrency ?? 1
  batches: for (const medium of ['app', 'email'] as const) {
    const channelJobs = jobs.filter(job => job.channel === medium)
    for (let i = 0; i < channelJobs.length; i += concurrency) {
      if (shouldStop?.()) break batches
      const batch = await Promise.allSettled(channelJobs.slice(i, i + concurrency).map(async job => {
        const deliveryId = deliveryIds.get(job.targetKey)
        if (!deliveryId) throw new Error('mail_delivery_missing')
        await runJob(job, deliveryId, id, ownerToken, check)
      }))
      const failure = batch.find(row => row.status === 'rejected')
      if (failure) throw failure.reason
    }
  }
  await check()
  return await prisma.$transaction(async tx => {
    await owned(tx, id, ownerToken)
    if (shouldStop) await tx.mailDelivery.updateMany({
      where: { sendId: id, status: 'pending' }, data: { status: 'not_started', reason: 'time_budget', finishedAt: new Date() },
    })
    const groups = await campaignGroups(tx, id)
    const draft = await finishCampaignDraft(tx, plan.draft, groups, Boolean(shouldStop))
    const response = { ...plan.response(groups), ...(draft ? { draft } : {}) }
    await tx.mailSend.update({ where: { id }, data: { status: 'finished', ownerToken: null, finishedAt: new Date(), totals: { planned, groups, response } } })
    await audit(tx, {
      action: `${journal}.finished`, entityType: 'mail_send', entityId: id, after: { groups },
    })
    return { status: 200, body: { ...response, ok: true, sendId: id } }
  }, SAVED_MAIL_TRANSACTION)
}
