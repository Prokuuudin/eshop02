import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { parseMailingStart } from './mailing-model'
import MailingCenter from './MailingCenter'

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
  const start = parseMailingStart(await searchParams, caps)
  return <MailingCenter canMarketingEmail={caps.canMarketingEmail} canNotify={caps.canNotify} start={start} />
}
