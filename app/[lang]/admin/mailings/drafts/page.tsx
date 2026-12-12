import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import DraftsList from './DraftsList'

/** «Черновики» of the mailings centre (stage 4b). The list comes from GET /api/admin/mailings/drafts. */
export default async function MailingDraftsPage(): Promise<React.ReactElement> {
  // As the centre itself (layout + page): marketing.manage; the API filters drafts by access.
  const caps = mailingCapabilities(await getServerUser())
  if (!caps.canOpen) notFound()
  return <DraftsList />
}
