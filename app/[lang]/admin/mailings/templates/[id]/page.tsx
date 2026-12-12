import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { getMailTemplate } from '@/lib/mailings/template-store'
import { MAIL_TEMPLATE_KINDS, allowedTemplateKinds, type MailTemplateKind } from '@/lib/mailings/saved-mail'
import { marketingAudiences } from '../../mailing-model'
import type { OpenedTemplate } from '../../template-model'
import TemplateEditor from '../TemplateEditor'

const TEMPLATE_ID = /^[A-Za-z0-9_-]{1,64}$/u

/**
 * The template editor (stage 4c): `…/templates/<id>`, or `…/templates/new?kind=marketing|service`
 * for a new one (created on the first meaningful input). A kind the caller may not change opens
 * read-only (a new one of it is not offered); the API checks every write again.
 */
export default async function MailingTemplatePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  const caps = mailingCapabilities(await getServerUser())
  if (!caps.canOpen) notFound()
  const editable = allowedTemplateKinds(caps)
  const sendable = (kind: MailTemplateKind) => (kind === 'service' ? caps.canNotify : marketingAudiences(caps).length > 0)
  const { id } = await params

  if (id === 'new') {
    const query = await searchParams
    const requested = Array.isArray(query.kind) ? query.kind[0] : query.kind
    const kind = MAIL_TEMPLATE_KINDS.find((k) => k === requested) ?? 'marketing'
    if (!editable.includes(kind)) notFound()
    return <TemplateEditor key="new" opened={null} kind={kind} editable canSend={sendable(kind)} />
  }

  if (!TEMPLATE_ID.test(id)) notFound()
  const record = await getMailTemplate(id)
  if (!record) notFound()
  const kind = record.kind as MailTemplateKind
  const opened: OpenedTemplate = {
    id: record.id,
    name: record.name,
    kind,
    revision: record.revision,
    content: record.content,
    createdByName: record.createdByName,
    updatedByName: record.updatedByName,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  }
  return <TemplateEditor key={`${record.id}-${record.revision}`} opened={opened} kind={kind} editable={editable.includes(kind)} canSend={sendable(kind)} />
}
