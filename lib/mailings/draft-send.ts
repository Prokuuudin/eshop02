import 'server-only'

import type { NextRequest } from 'next/server'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { appendServerAudit } from '@/lib/server-audit'
import type { ServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { SAVED_MAIL_TRANSACTION, actorName, lockDraftAttachments } from '@/lib/mailings/draft-store'
import {
  allowedDraftAccess, draftAttachmentNames, parseMailDraftContent,
  type MailDraftAccess, type MailDraftContent, type MailDraftStatus, type MailScenario,
} from '@/lib/mailings/saved-mail'
import { draftSendOutcome, draftSendRoute, type DeliveryTally, type DraftSendRoute } from '@/lib/mailings/draft-send-model'

/**
 * Sending a saved draft through /api/admin/broadcast or /api/admin/notifications/send (stage 4b).
 * The route builds its request from the draft's saved content, runs its usual checks (audience,
 * consents, opt-outs, permissions, attachments, limits) and only then moves the draft
 * `draft` → `sending` in one conditional statement on the confirmed revision (Д4): a second tab
 * or a retry finds it no longer `draft` and sends nothing. After delivery the draft gets its final
 * status from what was delivered (Д2, Д3). Nothing here retries or resets a send: a process that
 * stops mid-send leaves the draft `sending`, shown as «результат неизвестен».
 */

export type DraftSendRef = { id: string; revision: number }
type Actor = { user: ServerUser; request: NextRequest }
export type DraftSendFailure = { status: number; body: Record<string, unknown> }

/** `draftId` + `draftRevision` of a request; null when absent (the old request form). */
export function readDraftRef(body: unknown): DraftSendRef | null | 'invalid' {
  if (typeof body !== 'object' || body === null) return null
  const { draftId, draftRevision } = body as Record<string, unknown>
  if (draftId === undefined && draftRevision === undefined) return null
  if (typeof draftId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(draftId)) return 'invalid'
  if (typeof draftRevision !== 'number' || !Number.isSafeInteger(draftRevision) || draftRevision < 1) return 'invalid'
  return { id: draftId, revision: draftRevision }
}

const failure = (status: number, body: Record<string, unknown>): DraftSendFailure => ({ status, body })

/**
 * The draft to send, if the caller may hold it, it is a `draft` at exactly the confirmed revision
 * and it belongs to this route. Nothing changes yet.
 */
export async function loadDraftForSend(
  ref: DraftSendRef,
  user: ServerUser,
  route: DraftSendRoute,
): Promise<{ ok: true; scenario: MailScenario; content: MailDraftContent } | ({ ok: false } & DraftSendFailure)> {
  const allowed = allowedDraftAccess(mailingCapabilities(user))
  const row = await prisma.mailDraft.findUnique({
    where: { id: ref.id },
    select: { scenario: true, access: true, status: true, revision: true, content: true, updatedAt: true, updatedByName: true },
  })
  if (!row || !allowed.includes(row.access as MailDraftAccess)) return { ok: false, ...failure(404, { error: 'draft_not_found' }) }
  if (row.status !== 'draft') return { ok: false, ...failure(409, { error: 'draft_not_editable', status: row.status, revision: row.revision }) }
  if (row.revision !== ref.revision) {
    return { ok: false, ...failure(409, { error: 'draft_conflict', revision: row.revision, updatedAt: row.updatedAt, updatedByName: row.updatedByName }) }
  }
  const scenario = row.scenario as MailScenario
  const parsed = parseMailDraftContent(scenario, row.content)
  if (!parsed.ok) return { ok: false, ...failure(400, { error: parsed.error, path: parsed.path, reason: parsed.reason }) }
  if (draftSendRoute(scenario, parsed.content) !== route) return { ok: false, ...failure(400, { error: 'draft_route_mismatch' }) }
  return { ok: true, scenario, content: parsed.content }
}

/**
 * `draft` → `sending` at exactly the confirmed revision, with the attachments share-locked and
 * checked in the same transaction (the media library cannot remove them while the draft lists
 * them). Resolves to the `sending` revision, or why the send must not start.
 */
export async function beginDraftSend(
  ref: DraftSendRef,
  content: MailDraftContent,
  route: DraftSendRoute,
  actor: Actor,
): Promise<{ ok: true; revision: number } | ({ ok: false } & DraftSendFailure)> {
  return prisma.$transaction(async (tx) => {
    const missing = await lockDraftAttachments(tx, draftAttachmentNames(content))
    if (missing.length) return { ok: false as const, ...failure(400, { error: 'asset_not_found' }) }
    const { count } = await tx.mailDraft.updateMany({
      where: { id: ref.id, revision: ref.revision, status: 'draft' },
      data: { status: 'sending', revision: { increment: 1 }, updatedById: actor.user.id, updatedByName: actorName(actor.user) },
    })
    if (count === 0) {
      const row = await tx.mailDraft.findUnique({ where: { id: ref.id }, select: { status: true, revision: true, updatedAt: true, updatedByName: true } })
      if (!row) return { ok: false as const, ...failure(404, { error: 'draft_not_found' }) }
      return row.status !== 'draft'
        ? { ok: false as const, ...failure(409, { error: 'draft_not_editable', status: row.status, revision: row.revision }) }
        : { ok: false as const, ...failure(409, { error: 'draft_conflict', revision: row.revision, updatedAt: row.updatedAt, updatedByName: row.updatedByName }) }
    }
    const row = await tx.mailDraft.findUniqueOrThrow({ where: { id: ref.id }, select: { name: true, revision: true } })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_draft.send_started', entityType: 'mail_draft', entityId: ref.id, entityTitle: row.name,
      before: { status: 'draft', revision: ref.revision }, after: { status: 'sending', revision: row.revision, route },
    })
    return { ok: true as const, revision: row.revision }
  }, SAVED_MAIL_TRANSACTION)
}

/**
 * The final status of a send: written only over the `sending` state this request set, with the
 * route's counters (never addresses). Resolves to the status and revision for the response.
 */
export async function finishDraftSend(
  id: string,
  sendingRevision: number,
  tally: DeliveryTally,
  counters: Record<string, unknown>,
  actor: Actor,
): Promise<{ status: Exclude<MailDraftStatus, 'sending'> | 'sending'; revision: number }> {
  const status = draftSendOutcome(tally)
  const sendResult = { ...counters, delivered: tally.delivered, failed: tally.failed, interrupted: tally.interrupted } as Prisma.InputJsonValue
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.mailDraft.updateMany({
      where: { id, revision: sendingRevision, status: 'sending' },
      data: {
        status, sendResult, revision: { increment: 1 },
        ...(status === 'draft' ? {} : { sentAt: new Date() }),
        updatedById: actor.user.id, updatedByName: actorName(actor.user),
      },
    })
    // Never expected (only this request holds `sending`); the draft then stays as it is.
    if (count === 0) {
      const row = await tx.mailDraft.findUnique({ where: { id }, select: { status: true, revision: true } })
      return { status: (row?.status ?? 'sending') as Exclude<MailDraftStatus, 'sending'> | 'sending', revision: row?.revision ?? sendingRevision }
    }
    const row = await tx.mailDraft.findUniqueOrThrow({ where: { id }, select: { name: true, revision: true } })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_draft.send_finished', entityType: 'mail_draft', entityId: id, entityTitle: row.name,
      before: { status: 'sending', revision: sendingRevision }, after: { status, revision: row.revision, ...(sendResult as Record<string, unknown>) },
    })
    return { status, revision: row.revision }
  }, SAVED_MAIL_TRANSACTION)
}
