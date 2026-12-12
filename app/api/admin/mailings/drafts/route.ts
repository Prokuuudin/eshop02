import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { createMailDraft, listMailDrafts } from '@/lib/mailings/draft-store'
import { MAIL_SCENARIOS, allowedDraftAccess, type MailScenario } from '@/lib/mailings/saved-mail'
import { badRequest, failureResponse, parseName, readBody } from '@/lib/mailings/saved-mail-http'

export const runtime = 'nodejs'

/** Drafts the caller may hold (without content), newest first. */
export async function GET(): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const auth = { user, caps: mailingCapabilities(user) }
    return NextResponse.json({ drafts: await listMailDrafts(allowedDraftAccess(auth.caps)) })
  } catch (error) {
    logApiError('mail_drafts_list_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}

/** Creates a draft: `{ name?, scenario, content }` → `{ id, revision, updatedAt }`. */
export async function POST(request: NextRequest): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const auth = { user, caps: mailingCapabilities(user) }
    const allowed = allowedDraftAccess(auth.caps)
    if (allowed.length === 0) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    const body = await readBody(request)
    if (!body) return badRequest('invalid_body')
    const scenario = body.scenario as MailScenario
    if (!MAIL_SCENARIOS.includes(scenario)) return badRequest('invalid_scenario')
    const name = body.name === undefined ? '' : parseName(body.name)
    if (name === null) return badRequest('invalid_name')
    const result = await createMailDraft({ name, scenario, content: body.content }, allowed, { user: auth.user, request })
    if (!result.ok) return failureResponse(result)
    return NextResponse.json(result.value, { status: 201 })
  } catch (error) {
    logApiError('mail_draft_create_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
