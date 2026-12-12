import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { duplicateMailTemplate } from '@/lib/mailings/template-store'
import { allowedTemplateKinds } from '@/lib/mailings/saved-mail'
import { badRequest, failureResponse, parseName, readBody } from '@/lib/mailings/saved-mail-http'

export const runtime = 'nodejs'

/** A copy as a new template: `{ name? }` → `{ id, revision, updatedAt }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const auth = { user, caps: mailingCapabilities(user) }
    const { id } = await params
    if (!/^[A-Za-z0-9_-]{1,64}$/u.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
    const body = await readBody(request) ?? {}
    const name = body.name === undefined ? undefined : parseName(body.name)
    if (name === null) return badRequest('invalid_name')
    const result = await duplicateMailTemplate(id, { name }, allowedTemplateKinds(auth.caps), { user: auth.user, request })
    return result.ok ? NextResponse.json(result.value, { status: 201 }) : failureResponse(result)
  } catch (error) {
    logApiError('mail_template_duplicate_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
