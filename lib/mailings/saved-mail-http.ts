import 'server-only'

import { NextResponse, type NextRequest } from 'next/server'
import { mailNameSchema } from '@/lib/mailings/saved-mail'
import type { DraftFailure } from '@/lib/mailings/draft-store'
import type { TemplateFailure } from '@/lib/mailings/template-store'

/**
 * Request handling shared by the draft and template routes (app/api/admin/mailings). Each route
 * first requires `marketing.manage` (requireAdminPermission, which the session guard test checks)
 * and takes what the user may hold from lib/mailings/capabilities.ts — the same checks as the send
 * routes. Cross-site mutations are refused before this by proxy.ts (lib/api-guard).
 */
export async function readBody(request: NextRequest): Promise<Record<string, unknown> | null> {
  const body = await request.json().catch(() => null) as unknown
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null
}

/** A name as typed, trimmed; empty is allowed (the interface shows «Без названия»). */
export function parseName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const parsed = mailNameSchema.safeParse(value.trim())
  return parsed.success ? parsed.data : null
}

export function parseRevision(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null
}

export const badRequest = (error: string, extra: Record<string, unknown> = {}): NextResponse =>
  NextResponse.json({ error, ...extra }, { status: 400 })

export function failureResponse(failure: DraftFailure | TemplateFailure): NextResponse {
  const { ok: _ok, error, ...details } = failure
  void _ok
  const status = error === 'not_found' ? 404
    : error === 'forbidden' ? 403
    : error === 'draft_conflict' || error === 'template_conflict' || error === 'draft_not_editable' ? 409
    : 400
  return NextResponse.json({ error, ...details }, { status })
}
