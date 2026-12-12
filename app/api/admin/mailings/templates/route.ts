import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { createMailTemplate, listMailTemplates } from '@/lib/mailings/template-store'
import { MAIL_TEMPLATE_KINDS, allowedTemplateKinds, type MailTemplateKind } from '@/lib/mailings/saved-mail'
import { badRequest, failureResponse, parseName, readBody } from '@/lib/mailings/saved-mail-http'

export const runtime = 'nodejs'

/** All templates (without content): every user of the centre may read them. */
export async function GET(): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const auth = { user, caps: mailingCapabilities(user) }
    return NextResponse.json({ templates: await listMailTemplates(), editableKinds: allowedTemplateKinds(auth.caps) })
  } catch (error) {
    logApiError('mail_templates_list_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}

/** Creates a template: `{ name?, kind, content }` → `{ id, revision, updatedAt }`. */
export async function POST(request: NextRequest): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const auth = { user, caps: mailingCapabilities(user) }
    const body = await readBody(request)
    if (!body) return badRequest('invalid_body')
    const kind = body.kind as MailTemplateKind
    if (!MAIL_TEMPLATE_KINDS.includes(kind)) return badRequest('invalid_kind')
    const name = body.name === undefined ? '' : parseName(body.name)
    if (name === null) return badRequest('invalid_name')
    const result = await createMailTemplate({ name, kind, content: body.content }, allowedTemplateKinds(auth.caps), { user: auth.user, request })
    return result.ok ? NextResponse.json(result.value, { status: 201 }) : failureResponse(result)
  } catch (error) {
    logApiError('mail_template_create_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
