import 'server-only'

import { prisma } from '@/lib/prisma'
import type { ServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import {
  allowedDraftAccess, parseMailDraftContent,
  type MailDraftAccess, type MailDraftContent, type MailScenario,
} from '@/lib/mailings/saved-mail'
import { draftSendRoute, type DraftSendRoute } from '@/lib/mailings/draft-send-model'

export type DraftSendRef = { id: string; revision: number }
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
