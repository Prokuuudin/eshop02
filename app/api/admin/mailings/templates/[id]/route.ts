import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { deleteMailTemplate, getMailTemplate, renameMailTemplate, saveMailTemplate } from '@/lib/mailings/template-store'
import { allowedTemplateKinds } from '@/lib/mailings/saved-mail'
import { badRequest, failureResponse, parseName, parseRevision, readBody } from '@/lib/mailings/saved-mail-http'

export const runtime = 'nodejs'

type Context = { params: Promise<{ id: string }> }
const ID = /^[A-Za-z0-9_-]{1,64}$/u
const notFound = (): NextResponse => NextResponse.json({ error: 'not_found' }, { status: 404 })

export async function GET(_request: NextRequest, { params }: Context): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const { id } = await params
    if (!ID.test(id)) return notFound()
    const template = await getMailTemplate(id)
    return template ? NextResponse.json({ template }) : notFound()
  } catch (error) {
    logApiError('mail_template_read_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}

/** Saves content: `{ expectedRevision, content, name? }` → `{ revision, updatedAt }`; 409 on a newer revision. */
export async function PUT(request: NextRequest, { params }: Context): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const auth = { user, caps: mailingCapabilities(user) }
    const { id } = await params
    if (!ID.test(id)) return notFound()
    const body = await readBody(request)
    if (!body) return badRequest('invalid_body')
    const expectedRevision = parseRevision(body.expectedRevision)
    if (expectedRevision === null) return badRequest('invalid_revision')
    const name = body.name === undefined ? undefined : parseName(body.name)
    if (name === null) return badRequest('invalid_name')
    const result = await saveMailTemplate(id, { expectedRevision, content: body.content, name }, allowedTemplateKinds(auth.caps), { user: auth.user, request })
    return result.ok ? NextResponse.json(result.value) : failureResponse(result)
  } catch (error) {
    logApiError('mail_template_save_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}

/** Renames: `{ expectedRevision, name }`. */
export async function PATCH(request: NextRequest, { params }: Context): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const auth = { user, caps: mailingCapabilities(user) }
    const { id } = await params
    if (!ID.test(id)) return notFound()
    const body = await readBody(request)
    if (!body) return badRequest('invalid_body')
    const expectedRevision = parseRevision(body.expectedRevision)
    if (expectedRevision === null) return badRequest('invalid_revision')
    const name = parseName(body.name)
    if (name === null) return badRequest('invalid_name')
    const result = await renameMailTemplate(id, { expectedRevision, name }, allowedTemplateKinds(auth.caps), { user: auth.user, request })
    return result.ok ? NextResponse.json(result.value) : failureResponse(result)
  } catch (error) {
    logApiError('mail_template_rename_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}

/** Deletes: `{ expectedRevision }`. Drafts made from the template keep their own copy. */
export async function DELETE(request: NextRequest, { params }: Context): Promise<Response> {
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) return user
    const auth = { user, caps: mailingCapabilities(user) }
    const { id } = await params
    if (!ID.test(id)) return notFound()
    const body = await readBody(request)
    const expectedRevision = parseRevision(body?.expectedRevision)
    if (expectedRevision === null) return badRequest('invalid_revision')
    const result = await deleteMailTemplate(id, { expectedRevision }, allowedTemplateKinds(auth.caps), { user: auth.user, request })
    return result.ok ? NextResponse.json({ ok: true }) : failureResponse(result)
  } catch (error) {
    logApiError('mail_template_delete_failed', error)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
