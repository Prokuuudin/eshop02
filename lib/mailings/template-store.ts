import 'server-only'

import { Prisma } from '@/generated/prisma/client'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { appendServerAudit } from '@/lib/server-audit'
import { SAVED_MAIL_TRANSACTION, actorName, type SavedMailActor } from '@/lib/mailings/draft-store'
import {
  parseMailTemplateContent, type MailTemplateContent, type MailTemplateKind, type SavedMailError,
} from '@/lib/mailings/saved-mail'

/**
 * Mailing templates (stage 4): content only — subject, letter, type and account card; never
 * recipients, channels or attachments. Every user of the centre reads them; writes are limited
 * by kind (lib/mailings/saved-mail.ts allowedTemplateKinds). Same revision rule as drafts.
 */

const summarySelect = {
  id: true, name: true, kind: true, revision: true,
  createdByName: true, updatedByName: true, createdAt: true, updatedAt: true,
} as const

export type MailTemplateSummary = Prisma.MailTemplateGetPayload<{ select: typeof summarySelect }>
export type MailTemplateRecord = MailTemplateSummary & { content: MailTemplateContent }

export type TemplateFailure =
  | ({ ok: false } & SavedMailError)
  | { ok: false; error: 'not_found' | 'forbidden' | 'invalid_name' }
  | { ok: false; error: 'template_conflict'; revision: number; updatedAt: Date; updatedByName: string }

type Result<T> = { ok: true; value: T } | TemplateFailure

const json = (content: MailTemplateContent): Prisma.InputJsonValue => content as unknown as Prisma.InputJsonValue

export async function listMailTemplates(): Promise<MailTemplateSummary[]> {
  return prisma.mailTemplate.findMany({ select: summarySelect, orderBy: { updatedAt: 'desc' }, take: 500 })
}

export async function getMailTemplate(id: string): Promise<MailTemplateRecord | null> {
  const row = await prisma.mailTemplate.findUnique({ where: { id }, select: { ...summarySelect, content: true } })
  return row ? { ...row, content: row.content as unknown as MailTemplateContent } : null
}

async function classifyMiss(tx: ExtendedTransactionClient, id: string, allowed: MailTemplateKind[]): Promise<TemplateFailure> {
  const row = await tx.mailTemplate.findUnique({ where: { id }, select: { kind: true, revision: true, updatedAt: true, updatedByName: true } })
  if (!row) return { ok: false, error: 'not_found' }
  if (!allowed.includes(row.kind as MailTemplateKind)) return { ok: false, error: 'forbidden' }
  return { ok: false, error: 'template_conflict', revision: row.revision, updatedAt: row.updatedAt, updatedByName: row.updatedByName }
}

export async function createMailTemplate(
  input: { name: string; kind: MailTemplateKind; content: unknown },
  allowed: MailTemplateKind[],
  actor: SavedMailActor,
): Promise<Result<{ id: string; revision: number; updatedAt: Date }>> {
  if (!allowed.includes(input.kind)) return { ok: false, error: 'forbidden' }
  const parsed = parseMailTemplateContent(input.kind, input.content)
  if (!parsed.ok) return parsed
  return prisma.$transaction(async (tx) => {
    const name = actorName(actor.user)
    const template = await tx.mailTemplate.create({
      data: {
        name: input.name, kind: input.kind, content: json(parsed.content),
        createdById: actor.user.id, createdByName: name, updatedById: actor.user.id, updatedByName: name,
      },
      select: { id: true, revision: true, updatedAt: true, name: true, kind: true },
    })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_template.created', entityType: 'mail_template', entityId: template.id, entityTitle: template.name,
      before: null, after: { name: template.name, kind: template.kind },
    })
    return { ok: true as const, value: { id: template.id, revision: template.revision, updatedAt: template.updatedAt } }
  }, SAVED_MAIL_TRANSACTION)
}

/** Saves new content at exactly `expectedRevision` (autosave: not audited; a changed name is). */
export async function saveMailTemplate(
  id: string,
  input: { expectedRevision: number; content: unknown; name?: string },
  allowed: MailTemplateKind[],
  actor: SavedMailActor,
): Promise<Result<{ revision: number; updatedAt: Date }>> {
  const current = await prisma.mailTemplate.findUnique({ where: { id }, select: { kind: true, name: true } })
  if (!current) return { ok: false, error: 'not_found' }
  const kind = current.kind as MailTemplateKind
  if (!allowed.includes(kind)) return { ok: false, error: 'forbidden' }
  const parsed = parseMailTemplateContent(kind, input.content)
  if (!parsed.ok) return parsed
  return prisma.$transaction(async (tx): Promise<Result<{ revision: number; updatedAt: Date }>> => {
    const { count } = await tx.mailTemplate.updateMany({
      where: { id, revision: input.expectedRevision, kind: { in: allowed } },
      data: {
        content: json(parsed.content), ...(input.name !== undefined ? { name: input.name } : {}),
        revision: { increment: 1 }, updatedById: actor.user.id, updatedByName: actorName(actor.user),
      },
    })
    if (count === 0) return classifyMiss(tx, id, allowed)
    const saved = await tx.mailTemplate.findUniqueOrThrow({ where: { id }, select: { revision: true, updatedAt: true, name: true } })
    if (input.name !== undefined && input.name !== current.name) {
      await appendServerAudit(tx, actor.request, actor.user, {
        action: 'mail_template.renamed', entityType: 'mail_template', entityId: id, entityTitle: saved.name,
        before: { name: current.name }, after: { name: saved.name },
      })
    }
    return { ok: true, value: { revision: saved.revision, updatedAt: saved.updatedAt } }
  }, SAVED_MAIL_TRANSACTION)
}

export async function renameMailTemplate(
  id: string,
  input: { expectedRevision: number; name: string },
  allowed: MailTemplateKind[],
  actor: SavedMailActor,
): Promise<Result<{ revision: number; updatedAt: Date }>> {
  return prisma.$transaction(async (tx): Promise<Result<{ revision: number; updatedAt: Date }>> => {
    const before = await tx.mailTemplate.findUnique({ where: { id }, select: { name: true } })
    const { count } = await tx.mailTemplate.updateMany({
      where: { id, revision: input.expectedRevision, kind: { in: allowed } },
      data: { name: input.name, revision: { increment: 1 }, updatedById: actor.user.id, updatedByName: actorName(actor.user) },
    })
    if (count === 0) return classifyMiss(tx, id, allowed)
    const saved = await tx.mailTemplate.findUniqueOrThrow({ where: { id }, select: { revision: true, updatedAt: true, name: true } })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_template.renamed', entityType: 'mail_template', entityId: id, entityTitle: saved.name,
      before: { name: before?.name ?? null }, after: { name: saved.name },
    })
    return { ok: true, value: { revision: saved.revision, updatedAt: saved.updatedAt } }
  }, SAVED_MAIL_TRANSACTION)
}

export async function deleteMailTemplate(
  id: string,
  input: { expectedRevision: number },
  allowed: MailTemplateKind[],
  actor: SavedMailActor,
): Promise<Result<{ id: string }>> {
  return prisma.$transaction(async (tx): Promise<Result<{ id: string }>> => {
    const before = await tx.mailTemplate.findUnique({ where: { id }, select: { name: true, kind: true } })
    const { count } = await tx.mailTemplate.deleteMany({ where: { id, revision: input.expectedRevision, kind: { in: allowed } } })
    if (count === 0) return classifyMiss(tx, id, allowed)
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_template.deleted', entityType: 'mail_template', entityId: id, entityTitle: before?.name ?? null,
      before: before ? { name: before.name, kind: before.kind } : null, after: null,
    })
    return { ok: true, value: { id } }
  }, SAVED_MAIL_TRANSACTION)
}

export async function duplicateMailTemplate(
  id: string,
  input: { name?: string },
  allowed: MailTemplateKind[],
  actor: SavedMailActor,
): Promise<Result<{ id: string; revision: number; updatedAt: Date }>> {
  const source = await getMailTemplate(id)
  if (!source) return { ok: false, error: 'not_found' }
  const kind = source.kind as MailTemplateKind
  if (!allowed.includes(kind)) return { ok: false, error: 'forbidden' }
  return prisma.$transaction(async (tx) => {
    const name = actorName(actor.user)
    const copy = await tx.mailTemplate.create({
      data: {
        name: input.name ?? source.name, kind, content: json(source.content),
        createdById: actor.user.id, createdByName: name, updatedById: actor.user.id, updatedByName: name,
      },
      select: { id: true, revision: true, updatedAt: true, name: true, kind: true },
    })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_template.duplicated', entityType: 'mail_template', entityId: copy.id, entityTitle: copy.name,
      before: null, after: { name: copy.name, kind: copy.kind, sourceId: id },
    })
    return { ok: true as const, value: { id: copy.id, revision: copy.revision, updatedAt: copy.updatedAt } }
  }, SAVED_MAIL_TRANSACTION)
}
