import 'server-only'

import { createHash } from 'node:crypto'
import type { NextRequest } from 'next/server'
import type { Prisma } from '@/generated/prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { appendServerAudit } from '@/lib/server-audit'
import { hasAdminPermission } from '@/lib/admin-permissions'
import type { ServerUser } from '@/lib/server-auth'
import { createMailDraft, SAVED_MAIL_TRANSACTION } from './draft-store'
import { campaignGroups, finishCampaignDraft } from './campaign'
import { DETAIL_RETENTION_MS, historyAccess } from './history'
import { withMailSendLock } from './send-lock'
import { parseMailTemplateContent, draftContentFromTemplate, type MailDraftAccess, type MailScenario } from './saved-mail'

type Actor = { request: NextRequest; user: ServerUser }
type ActionResult = { status: number; body: Record<string, unknown> }
const failure = (status: number, error: string): ActionResult => ({ status, body: { error } })
const success = (body: Record<string, unknown>): ActionResult => ({ status: 200, body: { ok: true, ...body } })
const reference = z.string().regex(/^[A-Za-z0-9_-]{1,72}$/u)
const ticket = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$/u)

export async function makeDraftFromHistory(id: string, actor: Actor): Promise<ActionResult> {
  const allowed = historyAccess(actor.user)
  const row = await prisma.mailSend.findFirst({
    where: { id, kind: 'campaign', access: { in: allowed } },
    select: { name: true, scenario: true, snapshot: true, snapshotVersion: true },
  })
  if (!row) return failure(404, 'not_found')
  if (row.snapshotVersion !== 1) return failure(409, 'unsupported_snapshot')
  const saved = row.snapshot as { content?: unknown }
  const parsed = parseMailTemplateContent(row.scenario === 'marketing' ? 'marketing' : 'service', saved?.content)
  if (!parsed.ok) return failure(409, 'unsupported_snapshot')
  const result = await createMailDraft({
    name: row.name.slice(0, 100), scenario: row.scenario as MailScenario,
    content: draftContentFromTemplate(parsed.content),
  }, allowed as MailDraftAccess[], actor)
  return result.ok ? success({ id: result.value.id }) : failure(result.error === 'forbidden' ? 403 : 400, result.error)
}

export async function reconcileHistory(id: string, actor: Actor): Promise<ActionResult> {
  const where = { id, kind: 'campaign' as const, access: { in: historyAccess(actor.user) } }
  const match = await prisma.mailSend.findFirst({ where, select: { id: true } })
  if (!match) return failure(404, 'not_found')
  const result = await withMailSendLock(id, async check => {
    await check()
    return prisma.$transaction(async tx => {
      const current = await tx.mailSend.findFirst({ where, select: { draftId: true, draftRevision: true, status: true, generation: true, totals: true } })
      if (!current) return failure(404, 'not_found')
      if (current.status !== 'running') return failure(409, 'mail_send_already_finished')
      const finishedAt = new Date()
      const changed = await tx.mailSend.updateMany({
        where: { id, status: 'running', generation: current.generation },
        data: { status: 'interrupted', finishedAt, generation: { increment: 1 }, ownerToken: null },
      })
      if (!changed.count) return failure(409, 'mail_send_already_finished')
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
      await finishCampaignDraft(tx, draft, groups)
      const previous = current.totals as Prisma.InputJsonObject | null
      await tx.mailSend.update({ where: { id }, data: { totals: { ...previous, groups } } })
      await appendServerAudit(tx, actor.request, actor.user, {
        action: 'mail_send.reconciled', entityType: 'mail_send', entityId: id, after: { groups },
      })
      return success({ status: 'interrupted' })
    }, SAVED_MAIL_TRANSACTION)
  })
  return result ?? failure(409, 'mail_send_execution_lock_held')
}

const retentionInput = z.strictObject({
  mode: z.literal('retention'),
  ticket,
  expectedCount: z.number().int().min(0).optional(),
  expectedScope: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
})
const erasureInput = z.strictObject({
  mode: z.literal('subject'),
  ticket,
  key: z.enum(['accountId', 'subscriberId']),
  subject: reference,
  expectedCount: z.number().int().min(0).optional(),
  expectedScope: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
})

export async function anonymizeHistory(id: string, input: unknown, actor: Actor): Promise<ActionResult> {
  const allowed = historyAccess(actor.user)
  if (actor.user.platformRole !== 'admin' || !hasAdminPermission(actor.user, 'users.manage') || !allowed.length) return failure(403, 'forbidden')
  const parsed = z.union([retentionInput, erasureInput]).safeParse(input)
  if (!parsed.success) return failure(400, 'invalid_body')
  const body = parsed.data
  const where: Prisma.MailDeliveryWhereInput = {
    sendId: id, anonymizedAt: null,
    OR: [{ accountId: { not: null } }, { subscriberId: { not: null } }, { emailMask: { not: null } }, { notificationId: { not: null } }],
    ...(body.mode === 'subject' ? { [body.key]: body.subject } : {}),
  }
  return prisma.$transaction(async tx => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "MailSend" WHERE id = ${id} FOR UPDATE`
    if (!locked.length) return failure(404, 'not_found')
    const send = await tx.mailSend.findFirst({
      where: { id, kind: 'campaign', access: { in: allowed } }, select: { status: true, finishedAt: true },
    })
    if (!send) return failure(404, 'not_found')
    if (send.status === 'running' || !send.finishedAt) return failure(409, 'mail_send_not_finished')
    if (body.mode === 'retention' && send.finishedAt.valueOf() > Date.now() - DETAIL_RETENTION_MS) return failure(409, 'mail_send_retention_active')
    const rows = await tx.mailDelivery.findMany({ where, orderBy: { id: 'asc' }, select: { id: true } })
    const count = rows.length
    const scope = createHash('sha256').update(JSON.stringify([
      actor.user.id, id, body.ticket, body.mode, body.mode === 'subject' ? [body.key, body.subject] : null,
      rows.map(row => row.id),
    ])).digest('hex')
    if (body.expectedCount === undefined && body.expectedScope === undefined) return success({ count, scope, dryRun: true })
    if (count === 0) return success({ count })
    if (count !== body.expectedCount || scope !== body.expectedScope) return failure(409, 'mail_send_scope_changed')
    const changed = await tx.mailDelivery.updateMany({
      where, data: { accountId: null, subscriberId: null, emailMask: null, notificationId: null, anonymizedAt: new Date() },
    })
    if (changed.count !== count) throw new Error('anonymization_scope_changed')
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_send.anonymized', entityType: 'mail_send', entityId: id,
      after: { mode: body.mode, ticket: body.ticket, count },
    })
    return success({ count })
  }, SAVED_MAIL_TRANSACTION)
}

const legacyInput = z.strictObject({ verifiedStopped: z.literal(true), ticket })

/** Before the journal, there is no execution lock; an operator must verify termination outside the UI. */
export async function reconcileLegacyDraft(id: string, input: unknown, actor: Actor): Promise<ActionResult> {
  const allowed = historyAccess(actor.user)
  if (actor.user.platformRole !== 'admin' || !hasAdminPermission(actor.user, 'users.manage') || !allowed.length) return failure(403, 'forbidden')
  const parsed = legacyInput.safeParse(input)
  if (!parsed.success) return failure(400, 'invalid_body')
  return prisma.$transaction(async tx => {
    const row = await tx.mailDraft.findFirst({
      where: { id, access: { in: allowed } }, select: { revision: true, status: true },
    })
    if (!row) return failure(404, 'not_found')
    if (row.status !== 'sending') return failure(409, 'draft_not_sending')
    if (await tx.mailSend.findFirst({ where: { draftId: id, draftRevision: row.revision - 1 }, select: { id: true } })) return failure(409, 'use_mail_send_reconcile')
    const changed = await tx.mailDraft.updateMany({
      where: { id, revision: row.revision, status: 'sending' },
      data: { status: 'unknown', revision: { increment: 1 }, updatedById: actor.user.id },
    })
    if (!changed.count) return failure(409, 'draft_conflict')
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_draft.legacy_send_reconciled', entityType: 'mail_draft', entityId: id,
      before: { status: 'sending' }, after: { status: 'unknown', ticket: parsed.data.ticket, verifiedStopped: true },
    })
    return success({ status: 'unknown' })
  }, SAVED_MAIL_TRANSACTION)
}
