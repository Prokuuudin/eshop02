import { randomUUID } from 'node:crypto'
import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { getMailDraft } from '@/lib/mailings/draft-store'
import { getMailTemplate } from '@/lib/mailings/template-store'
import {
  allowedDraftAccess, draftContentFromTemplate, scenarioOfTemplateKind,
  type MailDraftStatus, type MailScenario, type MailTemplateKind,
} from '@/lib/mailings/saved-mail'
import { parseMailingStart } from './mailing-model'
import { startFromDraft, type DraftSeed, type OpenedDraft } from './draft-model'
import MailingCenter from './MailingCenter'

const SAVED_ID = /^[A-Za-z0-9_-]{1,64}$/u
const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

export default async function MailingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  // The layout refuses users without marketing.manage too; the page checks again because a
  // layout is not re-rendered on every navigation. The flags only decide which scenarios are
  // offered: the APIs behind them keep their own checks.
  const caps = mailingCapabilities(await getServerUser())
  if (!caps.canOpen) notFound()
  const query = await searchParams
  const start = parseMailingStart(query, caps)

  // `?draft=<id>` opens a saved draft, only if the caller may hold it (as GET /drafts/[id]).
  const draftParam = one(query.draft)
  const record = draftParam && SAVED_ID.test(draftParam) ? await getMailDraft(draftParam, allowedDraftAccess(caps)) : null
  const opened: OpenedDraft | null = record ? {
    id: record.id,
    name: record.name,
    scenario: record.scenario as MailScenario,
    status: record.status as MailDraftStatus,
    revision: record.revision,
    content: record.content,
    updatedAt: record.updatedAt.toISOString(),
    updatedByName: record.updatedByName,
    sentAt: record.sentAt?.toISOString() ?? null,
    sendResult: record.sendResult ?? null,
  } : null

  // `?template=<id>` (stage 4c) starts a new mailing with an independent copy of a template's
  // content: no link to the template, no audience, no attachments. Only a scenario the caller may
  // send is offered (a service template needs canNotify); every user of the centre reads templates.
  const templateParam = opened || draftParam ? undefined : one(query.template)
  const template = templateParam && SAVED_ID.test(templateParam) ? await getMailTemplate(templateParam) : null
  const templateScenario = template ? scenarioOfTemplateKind(template.kind as MailTemplateKind) : null
  const seed: DraftSeed | null = template && templateScenario && (templateScenario === 'notification' ? caps.canNotify : caps.canMarketingEmail || caps.canNotify)
    ? { scenario: templateScenario, name: template.name, content: draftContentFromTemplate(template.content) }
    : null

  // Every visit (a link, «Новая рассылка», the browser's address) mounts a fresh form; the draft
  // keeps what was saved.
  const preset = opened ?? seed
  return (
    <MailingCenter key={opened?.id ?? randomUUID()} canMarketingEmail={caps.canMarketingEmail} canNotify={caps.canNotify}
      start={preset ? startFromDraft(start, preset) : start} opened={opened} seed={seed} copied={one(query.copied) === '1'}
      draftMissing={!!draftParam && !opened} templateMissing={!!templateParam && !seed} />
  )
}
