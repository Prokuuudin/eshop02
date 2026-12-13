import 'server-only'

import { randomUUID, createHash } from 'node:crypto'
import type { ScheduledTask, ScheduledTaskStatus } from '@/generated/prisma/client'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { appendSystemServerAudit, type ServerAuditInput } from '@/lib/server-audit'
import { mapDbToServerUser } from '@/lib/server-auth'
import { campaignDeliveryPlan, campaignGroups, countCampaign, deliverClaimedCampaign } from './campaign'
import { SAVED_MAIL_TRANSACTION } from './draft-store'
import { prepareScheduledCampaign } from './prepare-scheduled'
import { reconcileCampaignFromWorker } from './reconcile-campaign'
import { allowedDraftAccess, type MailDraftAccess } from './saved-mail'
import { mailingCapabilities } from './capabilities'
import { scheduledMailingsEnabled } from './scheduled-input'
import { getScheduledCampaignForRecovery, ScheduleError } from './scheduled-store'
import { withMailSendLock, withScheduledMailingsLock } from './send-lock'
import { createMailSend } from './send-store'

const OVERDUE_MS = 30 * 60_000
export const SCHEDULED_MAILING_BUDGET = { preparationMs: 45_000, softMs: 10 * 60_000, hardMs: 12 * 60_000 }
type Claim = ScheduledTask & { recovering: boolean; initialError?: string }
type Check = () => Promise<void>
type Pass = { result: string; taskId?: string; delayMs?: number; plannedJobs?: number; generation?: number; emailAccepted?: number; emailUnknown?: number; appCreated?: number }
const audit = (tx: ExtendedTransactionClient, input: ServerAuditInput): Promise<void> =>
  appendSystemServerAudit(tx, {
    id: 'system:scheduled-mailings', name: 'Scheduled mailings', email: 'scheduled-mailings@system.invalid',
  }, input)
const taskAudit = (tx: ExtendedTransactionClient, taskId: string, action: string, after: object): Promise<void> =>
  audit(tx, { action: 'scheduled_mailing.' + action, entityType: 'scheduled_mailing', entityId: taskId, after })

async function dbNow(tx: ExtendedTransactionClient) {
  const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`
  return row.now
}

async function claimOne(check: Check): Promise<Claim | null> {
  await check()
  if (!scheduledMailingsEnabled()) return null
  return prisma.$transaction(async tx => {
    const [row] = await tx.$queryRaw<{ id: string; status: ScheduledTaskStatus }[]>`
      SELECT id, status FROM "ScheduledTask"
      WHERE type = 'mailing.send' AND (
        status = 'running' OR (status = 'scheduled' AND "dueAt" <= clock_timestamp()
          AND ("nextAttemptAt" <= clock_timestamp() OR "dueAt" < clock_timestamp() - interval '30 minutes'))
      )
      ORDER BY (status = 'running') DESC, "dueAt", id FOR UPDATE SKIP LOCKED LIMIT 1`
    if (!row) return null
    await check()
    const task = await tx.scheduledTask.update({
      where: { id: row.id },
      data: { status: 'running', claimedAt: new Date(), ownerToken: randomUUID(), generation: { increment: 1 } },
    })
    await taskAudit(tx, task.id, 'claimed', { generation: task.generation, recovering: row.status === 'running' })
    let initialError: string | undefined
    if (row.status !== 'running') {
      const mailing = await tx.scheduledMailing.findUnique({
        where: { taskId: task.id }, select: { confirmedById: true, access: true },
      })
      if (!mailing) initialError = 'invalid_send_link'
      else {
        try {
          await operator(tx, mailing.confirmedById, mailing.access)
        } catch (error) {
          if (!(error instanceof ScheduleError)) throw error
          initialError = error.code
        }
      }
    }
    return { ...task, recovering: row.status === 'running', initialError }
  }, SAVED_MAIL_TRANSACTION)
}

async function lockClaim(tx: ExtendedTransactionClient, task: Claim) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "ScheduledTask" WHERE id = ${task.id}::uuid AND status = 'running'
      AND generation = ${task.generation} AND "ownerToken" = ${task.ownerToken}::uuid FOR UPDATE`
  if (!row) throw new Error('scheduled_mailing_ownership_lost')
}

async function finalize(task: Claim, check: Check, code: string, temporary = false): Promise<Pass> {
  await check()
  return prisma.$transaction(async tx => {
    await lockClaim(tx, task)
    const now = await dbNow(tx)
    const mailing = await tx.scheduledMailing.findUnique({ where: { taskId: task.id }, select: { mailSendId: true, draftId: true, draftRevision: true } })
    if (temporary && mailing?.mailSendId) return { result: 'recovery_needed', taskId: task.id }
    const nextRetry = task.resultCode === 'retry_1' ? 2 : task.resultCode === 'retry_2' ? null : 1
    const nextAttemptAt = nextRetry ? new Date(now.getTime() + (nextRetry === 1 ? 60_000 : 300_000)) : null
    const expired = !mailing?.mailSendId && now.getTime() - task.dueAt.getTime() > OVERDUE_MS
    const retry = temporary && !expired && nextAttemptAt && nextAttemptAt.getTime() <= task.dueAt.getTime() + OVERDUE_MS
    const status = expired || code === 'missed' ? 'missed' : retry ? 'scheduled'
      : code === 'completed' || code === 'interrupted' || code === 'no_recipients' ? 'finished' : 'needs_attention'
    const resultCode = status === 'missed' ? 'missed' : retry ? 'retry_' + nextRetry : code
    if (code === 'no_recipients' && status === 'finished' && mailing && !mailing.mailSendId) {
      await tx.mailDraft.updateMany({
        where: { id: mailing.draftId, revision: mailing.draftRevision + 1, status: 'scheduled' },
        data: { status: 'draft', revision: { increment: 1 } },
      })
    }
    await tx.scheduledTask.update({ where: { id: task.id }, data: {
      status, resultCode, ownerToken: null, finishedAt: retry ? null : now,
      ...(retry && nextAttemptAt ? { nextAttemptAt } : {}),
    } })
    const groups = mailing?.mailSendId ? await campaignGroups(tx, mailing.mailSendId) : []
    const totals = {
      emailAccepted: countCampaign(groups, 'email', ['smtp_accepted']),
      emailUnknown: countCampaign(groups, 'email', ['smtp_unknown']),
      appCreated: countCampaign(groups, 'app', ['app_created']),
    }
    await taskAudit(tx, task.id, 'result', { status, resultCode, generation: task.generation, ...totals })
    return { result: resultCode, taskId: task.id, ...totals }
  }, SAVED_MAIL_TRANSACTION)
}

async function recover(task: Claim, check: Check): Promise<Pass> {
  const mailing = await prisma.scheduledMailing.findUnique({ where: { taskId: task.id }, select: { mailSendId: true } })
  if (!mailing?.mailSendId) return finalize(task, check, 'abandoned_before_send', true)
  const linked = await getScheduledCampaignForRecovery(task.id)
  if (!linked || linked.sendId !== mailing.mailSendId) return finalize(task, check, 'invalid_send_link')
  await check()
  const send = await prisma.mailSend.findUnique({ where: { id: linked.sendId }, select: { status: true } })
  if (send?.status === 'finished') return finalize(task, check, 'completed')
  if (send?.status === 'interrupted') return finalize(task, check, 'interrupted')
  const outcome = await reconcileCampaignFromWorker(linked.sendId, linked.originalActorId)
  if (outcome === 'interrupted') return finalize(task, check, 'interrupted')
  if (outcome === 'not_found') return finalize(task, check, 'invalid_send_link')
  return { result: 'recovery_needed', taskId: task.id }
}

async function operator(tx: ExtendedTransactionClient, id: string, access: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR SHARE`
  const row = await tx.user.findUnique({ where: { id } })
  if (!row || row.mustChangePassword || !allowedDraftAccess(mailingCapabilities(mapDbToServerUser(row))).includes(access as MailDraftAccess)) {
    throw new ScheduleError(403, 'operator_forbidden')
  }
  return row
}

async function sendClaim(task: Claim, check: Check, passStart: number): Promise<Pass> {
  const id = randomUUID()
  const token = randomUUID()
  const result = await withMailSendLock(id, async checkSend => {
    const ownership = async () => { await check(); await checkSend() }
    const prepared = await prisma.$transaction(async tx => {
      await lockClaim(tx, task)
      if (!scheduledMailingsEnabled()) throw new ScheduleError(409, 'scheduling_disabled')
      const mailing = await tx.scheduledMailing.findUnique({ where: { taskId: task.id } })
      if (!mailing || mailing.mailSendId) throw new ScheduleError(409, 'invalid_send_link')
      if ((await dbNow(tx)).getTime() - task.dueAt.getTime() > OVERDUE_MS) throw new ScheduleError(409, 'missed')
      const actor = await operator(tx, mailing.confirmedById, mailing.access)
      const plan = await prepareScheduledCampaign(tx, mailing)
      if ((await dbNow(tx)).getTime() - task.dueAt.getTime() > OVERDUE_MS) throw new ScheduleError(409, 'missed')
      if (Date.now() - passStart >= SCHEDULED_MAILING_BUDGET.preparationMs) throw new Error('scheduled_preparation_timeout')
      await ownership()
      if (!scheduledMailingsEnabled()) throw new ScheduleError(409, 'scheduling_disabled')
      const draft = { id: mailing.draftId, revision: mailing.draftRevision + 1 }
      const updated = await tx.mailDraft.updateMany({
        where: { id: draft.id, status: 'scheduled', revision: draft.revision },
        data: { status: 'sending', revision: { increment: 1 }, updatedById: actor.id },
      })
      if (!updated.count) throw new ScheduleError(409, 'draft_conflict')
      const { jobs, planned } = campaignDeliveryPlan(plan.jobs)
      const key = createHash('sha256').update('scheduled-mailing:' + task.id).digest('hex')
      await createMailSend(tx, {
        ...plan, id, kind: 'campaign', actorId: actor.id, actorName: actor.name ?? '',
        name: mailing.name, idempotencyKey: key, requestHash: key, ownerToken: token, draft, deliveries: jobs, totals: { planned },
      })
      await tx.scheduledMailing.update({ where: { taskId: task.id }, data: { mailSendId: id } })
      await tx.scheduledMailingImage.deleteMany({ where: { taskId: task.id } })
      await tx.scheduledMailingAsset.deleteMany({ where: { taskId: task.id } })
      await taskAudit(tx, task.id, 'started', { sendId: id, generation: task.generation, originalActorId: actor.id, jobs: jobs.length })
      // The mail-send row and the session checks are shared by all deliveries.
      // Keep worker batches serial to avoid lock contention at the 500-recipient limit.
      return { plan: { ...plan, draft, concurrency: 1 }, jobs, planned }
    }, { ...SAVED_MAIL_TRANSACTION, timeout: SCHEDULED_MAILING_BUDGET.preparationMs })
    await deliverClaimedCampaign(id, token, prepared.jobs, prepared.planned, prepared.plan, ownership, audit,
      'mail_send', () => Date.now() - passStart >= SCHEDULED_MAILING_BUDGET.softMs)
    return { ...await finalize(task, ownership, 'completed'), plannedJobs: prepared.jobs.length }
  })
  if (!result) throw new Error('scheduled_mail_send_lock_held')
  return result
}

export async function runScheduledMailings(): Promise<Pass> {
  if (!scheduledMailingsEnabled()) return { result: 'disabled' }
  const passStart = Date.now()
  return await withScheduledMailingsLock(async check => {
    const task = await claimOne(check)
    if (!task) return { result: 'idle' }
    let result: Pass
    try {
      if (task.initialError) result = await finalize(task, check, task.initialError)
      else result = task.recovering ? await recover(task, check) : await sendClaim(task, check, passStart)
    } catch (error) {
      if (task.recovering) throw error
      result = await finalize(task, check, error instanceof ScheduleError ? error.code : 'preparation_failed', !(error instanceof ScheduleError))
    }
    return { ...result, generation: task.generation, delayMs: Math.max(0, passStart - task.dueAt.getTime()) }
  }) ?? { result: 'busy' }
}
