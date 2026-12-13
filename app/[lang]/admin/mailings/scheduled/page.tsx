import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { scheduledMailingsEnabled } from '@/lib/mailings/scheduled-input'
import { ScheduledMailings } from './ScheduledMailings'

export default async function ScheduledMailingsPage({ searchParams }: {
  searchParams: Promise<{ task?: string }>
}): Promise<React.ReactElement> {
  const caps = mailingCapabilities(await getServerUser())
  if (!scheduledMailingsEnabled() || (!caps.canMarketingEmail && !caps.canNotify)) notFound()
  const { task } = await searchParams
  return <ScheduledMailings initialTask={typeof task === 'string' && /^[a-f0-9-]{36}$/iu.test(task) ? task : null} />
}
