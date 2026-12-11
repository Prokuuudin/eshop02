import { hasAdminPermission } from '@/lib/admin-permissions'

type Subject = Parameters<typeof hasAdminPermission>[0]

/**
 * What the unified mailings centre may offer this user. Mirrors the checks of the APIs it
 * calls, which stay authoritative: opening the centre needs `marketing.manage`
 * (lib/admin-permissions.ts), the marketing email scenario needs `users.manage`
 * (`requireAdmin` in /api/admin/broadcast, its recipients and the banner upload/list), and the
 * notification scenario needs `marketing.manage` and a platform admin
 * (/api/admin/notifications/send). The centre adds no permission of its own.
 */
export type MailingCapabilities = { canOpen: boolean; canMarketingEmail: boolean; canNotify: boolean }

export function mailingCapabilities(user: Subject): MailingCapabilities {
  const canOpen = hasAdminPermission(user, 'marketing.manage')
  return {
    canOpen,
    canMarketingEmail: canOpen && hasAdminPermission(user, 'users.manage'),
    canNotify: canOpen && user?.platformRole === 'admin',
  }
}
