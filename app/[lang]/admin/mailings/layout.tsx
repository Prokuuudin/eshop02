import type { ReactNode } from 'react'
import AdminServerPermission from '@/components/admin/AdminServerPermission'

/** The centre itself needs marketing.manage; each operation is checked again by its own API. */
export default function Layout({ children }: { children: ReactNode }): ReactNode {
  return <AdminServerPermission permission="marketing.manage">{children}</AdminServerPermission>
}
