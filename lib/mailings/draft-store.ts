import 'server-only'

import type { NextRequest } from 'next/server'
import { Prisma } from '@/generated/prisma/client'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { appendServerAudit } from '@/lib/server-audit'
import type { ServerUser } from '@/lib/server-auth'
import {
  draftAttachmentNames, duplicateDraftContent, mailDraftAccess, parseMailDraftContent,
  type MailDraftAccess, type MailDraftContent, type MailDraftStatus, type MailScenario, type SavedMailError,
} from '@/lib/mailings/saved-mail'

/**
 * Drafts of the mailings centre (stage 4, docs/tasks/email-marketing.md). Every write is one
 * conditional statement on `revision` (and `status`, `access`), so two tabs or two admins can
 * never overwrite each other: the loser gets `draft_conflict` and nothing is written (Д6).
 * Nothing here sends anything or deletes anything automatically (Д7).
 */

export type SavedMailActor = { user: ServerUser; request: NextRequest }

// Audit takes an advisory lock; Neon round trips are slow — longer than Prisma's 5 s default.
export const SAVED_MAIL_TRANSACTION = { maxWait: 10_000, timeout: 20_000 } as const

export const actorName = (user: ServerUser): string => (user.name?.trim() || user.email).slice(0, 200)

const summarySelect = {
  id: true, name: true, scenario: true, access: true, status: true, revision: true,
  createdByName: true, updatedByName: true, createdAt: true, updatedAt: true, sentAt: true,
} as const

export type MailDraftSummary = Prisma.MailDraftGetPayload<{ select: typeof summarySelect }>
export type MailDraftRecord = MailDraftSummary & { content: MailDraftContent; sendResult: unknown }

export type DraftFailure =
  | ({ ok: false } & SavedMailError)
  | { ok: false; error: 'not_found' | 'forbidden' | 'invalid_name' }
  | { ok: false; error: 'draft_conflict'; revision: number; updatedAt: Date; updatedByName: string }
  | { ok: false; error: 'draft_not_editable'; status: string }
  | { ok: false; error: 'attachment_not_found'; names: string[] }

type Result<T> = { ok: true; value: T } | DraftFailure

/**
 * Share-locks the attachments' MediaAsset rows until the transaction ends and returns the names
 * that do not exist. The media library deletes and replaces under FOR UPDATE and then checks
 * `MailDraft.attachmentNames`, so a file is either still there when the draft is saved, or the
 * save fails — never a saved draft pointing at a file deleted at the same moment.
 */
export async function lockDraftAttachments(tx: ExtendedTransactionClient, names: string[]): Promise<string[]> {
  if (names.length === 0) return []
  const rows = await tx.$queryRaw<{ name: string }[]>`
    SELECT name FROM "MediaAsset" WHERE name = ANY(${names}) ORDER BY name FOR SHARE`
  const found = new Set(rows.map((row) => row.name))
  return names.filter((name) => !found.has(name))
}

const auditView = (draft: { name: string; scenario: string; access: string; status: string }) =>
  ({ name: draft.name, scenario: draft.scenario, access: draft.access, status: draft.status })

const json = (content: MailDraftContent): Prisma.InputJsonValue => content as unknown as Prisma.InputJsonValue

export async function listMailDrafts(allowed: MailDraftAccess[]): Promise<MailDraftSummary[]> {
  if (allowed.length === 0) return []
  return prisma.mailDraft.findMany({ where: { access: { in: allowed } }, select: summarySelect, orderBy: { updatedAt: 'desc' }, take: 500 })
}

export async function getMailDraft(id: string, allowed: MailDraftAccess[]): Promise<MailDraftRecord | null> {
  const row = await prisma.mailDraft.findUnique({ where: { id }, select: { ...summarySelect, content: true, sendResult: true } })
  if (!row || !allowed.includes(row.access as MailDraftAccess)) return null
  return { ...row, content: row.content as unknown as MailDraftContent }
}

/** Why a conditional write changed nothing: gone (or not the caller's), not editable, or newer. */
async function classifyMiss(tx: ExtendedTransactionClient, id: string, allowed: MailDraftAccess[], editableOnly: boolean): Promise<DraftFailure> {
  const row = await tx.mailDraft.findUnique({ where: { id }, select: { access: true, status: true, revision: true, updatedAt: true, updatedByName: true } })
  if (!row || !allowed.includes(row.access as MailDraftAccess)) return { ok: false, error: 'not_found' }
  if (editableOnly ? row.status !== 'draft' : ['sending', 'scheduled'].includes(row.status)) return { ok: false, error: 'draft_not_editable', status: row.status }
  return { ok: false, error: 'draft_conflict', revision: row.revision, updatedAt: row.updatedAt, updatedByName: row.updatedByName }
}

export async function createMailDraft(
  input: { name: string; scenario: MailScenario; content: unknown },
  allowed: MailDraftAccess[],
  actor: SavedMailActor,
): Promise<Result<{ id: string; revision: number; updatedAt: Date }>> {
  const parsed = parseMailDraftContent(input.scenario, input.content)
  if (!parsed.ok) return parsed
  const access = mailDraftAccess(input.scenario, parsed.content.audience)
  if (!allowed.includes(access)) return { ok: false, error: 'forbidden' }
  const attachmentNames = draftAttachmentNames(parsed.content)
  return prisma.$transaction(async (tx): Promise<Result<{ id: string; revision: number; updatedAt: Date }>> => {
    const missing = await lockDraftAttachments(tx, attachmentNames)
    if (missing.length) return { ok: false, error: 'attachment_not_found', names: missing }
    const name = actorName(actor.user)
    const draft = await tx.mailDraft.create({
      data: {
        name: input.name, scenario: input.scenario, access, content: json(parsed.content), attachmentNames,
        createdById: actor.user.id, createdByName: name, updatedById: actor.user.id, updatedByName: name,
      },
      select: { id: true, revision: true, updatedAt: true, name: true, scenario: true, access: true, status: true },
    })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_draft.created', entityType: 'mail_draft', entityId: draft.id, entityTitle: draft.name,
      before: null, after: auditView(draft),
    })
    return { ok: true, value: { id: draft.id, revision: draft.revision, updatedAt: draft.updatedAt } }
  }, SAVED_MAIL_TRANSACTION)
}

/**
 * Saves new content (autosave or the «Сохранить черновик» button): only a `draft` at exactly
 * `expectedRevision`. Autosaves are not audited (too frequent); a changed name is.
 */
export async function saveMailDraft(
  id: string,
  input: { expectedRevision: number; content: unknown; name?: string },
  allowed: MailDraftAccess[],
  actor: SavedMailActor,
): Promise<Result<{ revision: number; updatedAt: Date }>> {
  const current = await prisma.mailDraft.findUnique({ where: { id }, select: { scenario: true, access: true, name: true } })
  if (!current || !allowed.includes(current.access as MailDraftAccess)) return { ok: false, error: 'not_found' }
  const scenario = current.scenario as MailScenario
  const parsed = parseMailDraftContent(scenario, input.content)
  if (!parsed.ok) return parsed
  const access = mailDraftAccess(scenario, parsed.content.audience)
  if (!allowed.includes(access)) return { ok: false, error: 'forbidden' }
  const attachmentNames = draftAttachmentNames(parsed.content)
  return prisma.$transaction(async (tx): Promise<Result<{ revision: number; updatedAt: Date }>> => {
    const missing = await lockDraftAttachments(tx, attachmentNames)
    if (missing.length) return { ok: false, error: 'attachment_not_found', names: missing }
    const { count } = await tx.mailDraft.updateMany({
      where: { id, revision: input.expectedRevision, status: 'draft', access: { in: allowed }, scenario },
      data: {
        content: json(parsed.content), attachmentNames, access,
        ...(input.name !== undefined ? { name: input.name } : {}),
        revision: { increment: 1 }, updatedById: actor.user.id, updatedByName: actorName(actor.user),
      },
    })
    if (count === 0) return classifyMiss(tx, id, allowed, true)
    const saved = await tx.mailDraft.findUniqueOrThrow({ where: { id }, select: { revision: true, updatedAt: true, name: true, scenario: true, access: true, status: true } })
    if (input.name !== undefined && input.name !== current.name) {
      await appendServerAudit(tx, actor.request, actor.user, {
        action: 'mail_draft.renamed', entityType: 'mail_draft', entityId: id, entityTitle: saved.name,
        before: { name: current.name }, after: { name: saved.name },
      })
    }
    return { ok: true, value: { revision: saved.revision, updatedAt: saved.updatedAt } }
  }, SAVED_MAIL_TRANSACTION)
}

/** Renames a draft in any status except `sending` (a sent mailing's name may still be tidied). */
export async function renameMailDraft(
  id: string,
  input: { expectedRevision: number; name: string },
  allowed: MailDraftAccess[],
  actor: SavedMailActor,
): Promise<Result<{ revision: number; updatedAt: Date }>> {
  return prisma.$transaction(async (tx): Promise<Result<{ revision: number; updatedAt: Date }>> => {
    const before = await tx.mailDraft.findUnique({ where: { id }, select: { name: true } })
    const { count } = await tx.mailDraft.updateMany({
      where: { id, revision: input.expectedRevision, status: { notIn: ['sending', 'scheduled'] }, access: { in: allowed } },
      data: { name: input.name, revision: { increment: 1 }, updatedById: actor.user.id, updatedByName: actorName(actor.user) },
    })
    if (count === 0) return classifyMiss(tx, id, allowed, false)
    const saved = await tx.mailDraft.findUniqueOrThrow({ where: { id }, select: { revision: true, updatedAt: true, name: true } })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_draft.renamed', entityType: 'mail_draft', entityId: id, entityTitle: saved.name,
      before: { name: before?.name ?? null }, after: { name: saved.name },
    })
    return { ok: true, value: { revision: saved.revision, updatedAt: saved.updatedAt } }
  }, SAVED_MAIL_TRANSACTION)
}

/** Deletes one draft on the admin's request, never while it is being sent. */
export async function deleteMailDraft(
  id: string,
  input: { expectedRevision: number },
  allowed: MailDraftAccess[],
  actor: SavedMailActor,
): Promise<Result<{ id: string }>> {
  return prisma.$transaction(async (tx): Promise<Result<{ id: string }>> => {
    const before = await tx.mailDraft.findUnique({ where: { id }, select: { name: true, scenario: true, access: true, status: true } })
    const { count } = await tx.mailDraft.deleteMany({
      where: { id, revision: input.expectedRevision, status: { notIn: ['sending', 'scheduled'] }, access: { in: allowed } },
    })
    if (count === 0) return classifyMiss(tx, id, allowed, false)
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_draft.deleted', entityType: 'mail_draft', entityId: id, entityTitle: before?.name ?? null,
      before: before ? auditView(before) : null, after: null,
    })
    return { ok: true, value: { id } }
  }, SAVED_MAIL_TRANSACTION)
}

/**
 * A copy as a new `draft`. A copy of a mailing sent only partly, with an unknown result or still
 * being sent carries no recipients (Д1); the copy's access is derived again from its content.
 */
export async function duplicateMailDraft(
  id: string,
  input: { name?: string },
  allowed: MailDraftAccess[],
  actor: SavedMailActor,
): Promise<Result<{ id: string; revision: number; updatedAt: Date }>> {
  const source = await getMailDraft(id, allowed)
  if (!source) return { ok: false, error: 'not_found' }
  const scenario = source.scenario as MailScenario
  const content = duplicateDraftContent(source.content, source.status as MailDraftStatus)
  const access = mailDraftAccess(scenario, content.audience)
  if (!allowed.includes(access)) return { ok: false, error: 'forbidden' }
  const attachmentNames = draftAttachmentNames(content)
  return prisma.$transaction(async (tx): Promise<Result<{ id: string; revision: number; updatedAt: Date }>> => {
    const missing = await lockDraftAttachments(tx, attachmentNames)
    if (missing.length) return { ok: false, error: 'attachment_not_found', names: missing }
    const name = actorName(actor.user)
    const copy = await tx.mailDraft.create({
      data: {
        name: input.name ?? source.name, scenario, access, content: json(content), attachmentNames,
        createdById: actor.user.id, createdByName: name, updatedById: actor.user.id, updatedByName: name,
      },
      select: { id: true, revision: true, updatedAt: true, name: true, scenario: true, access: true, status: true },
    })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_draft.duplicated', entityType: 'mail_draft', entityId: copy.id, entityTitle: copy.name,
      before: null, after: { ...auditView(copy), sourceId: id, sourceStatus: source.status, audienceKept: content.audience !== null || source.content.audience === null },
    })
    return { ok: true, value: { id: copy.id, revision: copy.revision, updatedAt: copy.updatedAt } }
  }, SAVED_MAIL_TRANSACTION)
}
