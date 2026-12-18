import 'server-only'

import { Prisma } from '@/generated/prisma/client'
import { getBroadcastRecipients, getScheduledSubscriptions } from '@/lib/admin/broadcast-audience'
import { customerSegmentCtes } from '@/lib/admin/customer-segments'
import { newsletterSubscriberUserIds, suppressedUserIds } from '@/lib/marketing-suppression'
import { narrowPlan, planRecipient } from '@/lib/notification-eligibility'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import { SAVED_MAIL_LIMITS, type MailDraftContent } from './saved-mail'
import type { ScheduledAudience } from './scheduled-input'

/** What of a mailing decides who receives it, besides the audience; the letter's content does not. */
export type AudienceDelivery = Pick<MailDraftContent, 'type' | 'channel'>
export type ScheduledEstimate = { recipients: number; email: number; app: number; overLimit: boolean }
const limit = SAVED_MAIL_LIMITS.recipients

export async function estimateScheduledAudience(
  db: ExtendedTransactionClient, audience: ScheduledAudience, content: AudienceDelivery,
): Promise<ScheduledEstimate> {
  if (audience.kind === 'subscribers_manual') {
    const rows = await getScheduledSubscriptions(db, { ids: audience.ids })
    return { recipients: rows.length, email: rows.length, app: 0, overLimit: false }
  }
  if (audience.kind === 'broadcast_list' || audience.kind === 'broadcast_segment') {
    const rows = await getBroadcastRecipients(audience.kind === 'broadcast_list' ? { list: audience.list }
      : { segment: audience.segment === 'all' ? undefined : audience.segment }, limit + 1, db)
    return { recipients: rows.length, email: rows.length, app: 0, overLimit: rows.length > limit }
  }

  const { ids: _ids, ...estimate } = await resolveScheduledAccounts(db, audience, content)
  void _ids
  return estimate
}

export async function resolveScheduledAccounts(
  db: ExtendedTransactionClient,
  audience: Extract<ScheduledAudience, { kind: 'accounts_all' | 'accounts_segment' | 'accounts_manual' }>,
  content: AudienceDelivery,
): Promise<ScheduledEstimate & { ids: string[] }> {
  const resolved: string[] = []
  const emails = new Set<string>()
  let app = 0
  let recipients = 0
  let cursor = ''
  // Fetch eligible customer candidates in bounded pages. The shared channel rules
  // decide which accounts count toward the ceiling, before email deduplication.
  for (;;) {
    const segment = audience.kind === 'accounts_segment' ? audience.segment : null
    const users = await db.$queryRaw<Array<{
      id: string; email: string; notificationsSubscribed: boolean; notificationChannel: string; marketingConsent: boolean
    }>>(Prisma.sql`
      ${segment ? Prisma.sql`WITH ${customerSegmentCtes}` : Prisma.empty}
      SELECT u.id, u.email, u."notificationsSubscribed", u."notificationChannel", u."marketingConsent"
      FROM "User" u
      WHERE u.id > ${cursor} AND u."platformRole" = 'customer' AND NOT u."mustChangePassword"
        AND u.email NOT ILIKE '%@client.local' AND u.email NOT ILIKE '%@deleted.invalid'
        ${audience.kind === 'accounts_manual' ? Prisma.sql`AND u.id = ANY(${audience.ids}::text[])` : Prisma.empty}
        ${segment ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM customers c WHERE lower(btrim(c.email)) = lower(btrim(u.email))
            ${segment === 'all' ? Prisma.empty : Prisma.sql`AND c.segment = ${segment}`}
        )` : Prisma.empty}
      ORDER BY u.id LIMIT ${limit}`)
    if (!users.length) break
    const ids = users.map(user => user.id)
    const [suppressed, subscribed] = await Promise.all([
      suppressedUserIds(db, ids).then(values => new Set(values)),
      newsletterSubscriberUserIds(db, ids).then(values => new Set(values)),
    ])
    for (const user of users) {
      const plan = narrowPlan(planRecipient(content.type, {
        ...user, marketingSuppressed: suppressed.has(user.id), newsletterSubscribed: subscribed.has(user.id),
      }), content.channel)
      if (plan.app || plan.email) {
        recipients++
        resolved.push(user.id)
      }
      if (plan.app) app++
      if (plan.email) emails.add(user.email.trim().toLowerCase())
      if (recipients > limit) return { ids: resolved, recipients, app, email: emails.size, overLimit: true }
    }
    if (users.length < limit) break
    cursor = users[users.length - 1].id
  }
  return { ids: resolved, recipients, app, email: emails.size, overLimit: false }
}
