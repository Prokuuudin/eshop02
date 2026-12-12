import { randomUUID } from 'node:crypto'
import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { getMailDraft } from '@/lib/mailings/draft-store'
import { allowedDraftAccess, type MailDraftStatus, type MailScenario } from '@/lib/mailings/saved-mail'
import { parseMailingStart } from './mailing-model'
import { startFromDraft, type OpenedDraft } from './draft-model'
import MailingCenter from './MailingCenter'

const DRAFT_ID = /^[A-Za-z0-9_-]{1,64}$/u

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
  const draftParam = Array.isArray(query.draft) ? query.draft[0] : query.draft
  const record = draftParam && DRAFT_ID.test(draftParam) ? await getMailDraft(draftParam, allowedDraftAccess(caps)) : null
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

  // Every visit (a link, «Новая рассылка», the browser's address) mounts a fresh form; the draft
  // keeps what was saved.
  return (
    <MailingCenter key={opened?.id ?? randomUUID()} canMarketingEmail={caps.canMarketingEmail} canNotify={caps.canNotify}
      start={opened ? startFromDraft(start, opened) : start} opened={opened} draftMissing={!!draftParam && !opened} />
  )
}
