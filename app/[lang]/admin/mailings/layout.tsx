import type { ReactNode } from 'react'
import { notFound } from 'next/navigation'
import { hasAdminPermission } from '@/lib/admin-permissions'
import { canManageTestAddresses } from '@/lib/mailings/test-addresses'
import { scheduledMailingsEnabled } from '@/lib/mailings/scheduled-input'
import { getServerUser } from '@/lib/server-auth'
import { MailingsNavigationAccess } from './MailingsTabs'

/** The centre itself needs marketing.manage; each operation is checked again by its own API. */
export default async function Layout({ children }: { children: ReactNode }): Promise<ReactNode> {
  const user = await getServerUser()
  if (!hasAdminPermission(user, 'marketing.manage')) notFound()
  return <MailingsNavigationAccess canManageAddresses={canManageTestAddresses(user)} canSchedule={scheduledMailingsEnabled()}>{children}</MailingsNavigationAccess>
}
