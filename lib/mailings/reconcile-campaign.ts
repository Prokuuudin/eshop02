import 'server-only'

import type { Prisma } from '@/generated/prisma/client'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { appendSystemServerAudit, type ServerAuditInput } from '@/lib/server-audit'
import { SAVED_MAIL_TRANSACTION } from './draft-store'
import { campaignGroups, finishCampaignDraft, type CampaignGroup } from './campaign'
import { withMailSendLock } from './send-lock'

type ReconciliationOutcome =
  | 'interrupted'
  | 'not_found'
  | 'mail_send_already_finished'
  | 'mail_send_execution_lock_held'

/** History supplies authorized access classes. A worker supplies the operator tied to its known send. */
export async function reconcileCampaign(
  id: string,
  scope: { access: string[] } | { actorId: string },
  audit: (tx: ExtendedTransactionClient, input: ServerAuditInput & { after: { groups: CampaignGroup[] } }) => Promise<void>,
): Promise<ReconciliationOutcome> {
  const where: Prisma.MailSendWhereInput = {
    id, kind: 'campaign', ...('access' in scope ? { access: { in: scope.access } } : { actorId: scope.actorId }),
  }
  const match = await prisma.mailSend.findFirst({ where, select: { id: true } })
  if (!match) return 'not_found'
  const result = await withMailSendLock(id, async check => {
    await check()
    return prisma.$transaction(async tx => {
      const current = await tx.mailSend.findFirst({ where, select: { draftId: true, draftRevision: true, status: true, generation: true, totals: true, scheduledMailing: { select: { taskId: true } } } })
      if (!current) return 'not_found' as const
      if (current.status !== 'running') return 'mail_send_already_finished' as const
      const finishedAt = new Date()
      const changed = await tx.mailSend.updateMany({
        where: { id, status: 'running', generation: current.generation },
        data: { status: 'interrupted', finishedAt, generation: { increment: 1 }, ownerToken: null },
      })
      if (!changed.count) return 'mail_send_already_finished' as const
      await tx.mailDeliveryAttempt.updateMany({
        where: { delivery: { sendId: id, channel: 'email', status: 'started' }, outcome: null },
        data: { outcome: 'smtp_unknown', finishedAt },
      })
      await tx.mailDelivery.updateMany({
        where: { sendId: id, status: 'started', channel: 'email' }, data: { status: 'smtp_unknown', finishedAt },
      })
      await tx.mailDelivery.updateMany({
        where: { sendId: id, OR: [{ status: 'pending' }, { status: 'started', channel: 'app' }] },
        data: { status: 'not_started', finishedAt },
      })
      const groups = await campaignGroups(tx, id)
      const draft = current.draftId && current.draftRevision ? { id: current.draftId, revision: current.draftRevision } : null
      await finishCampaignDraft(tx, draft, groups, Boolean(current.scheduledMailing))
      const previous = current.totals as Prisma.InputJsonObject | null
      await tx.mailSend.update({ where: { id }, data: { totals: { ...previous, groups } } })
      await audit(tx, {
        action: 'mail_send.reconciled', entityType: 'mail_send', entityId: id, after: { groups },
      })
      return 'interrupted' as const
    }, SAVED_MAIL_TRANSACTION)
  })
  return result ?? 'mail_send_execution_lock_held'
}

/** Call only for a send linked to work that the server owns and is recovering. */
export async function reconcileCampaignFromWorker(id: string, originalActorId: string): Promise<ReconciliationOutcome> {
  if (!originalActorId) return 'not_found'
  return reconcileCampaign(id, { actorId: originalActorId }, (tx, input) => appendSystemServerAudit(tx, {
    id: 'system:mailings-recovery', email: 'mailings-recovery@system.invalid', name: 'Mailings recovery',
  }, {
    ...input,
    after: { ...input.after, originalActorId },
  }))
}
