import { z } from 'zod'
import { CUSTOMER_SEGMENTS } from '@/lib/admin/customer-segments'
import { BROADCAST_LISTS } from '@/lib/admin/broadcast-audience'
import { SAVED_MAIL_LIMITS } from './saved-mail'

export const scheduledMailingId = z.uuid()
const revision = z.number().int().min(1).max(2147483647)
const segment = z.enum([...CUSTOMER_SEGMENTS, 'all'])
const accountIds = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u)).min(1).max(SAVED_MAIL_LIMITS.recipients)
const subscriptionIds = z.array(z.uuid()).min(1).max(SAVED_MAIL_LIMITS.recipients)
export const scheduledAudience = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('broadcast_list'), list: z.enum(BROADCAST_LISTS) }),
  z.strictObject({ kind: z.literal('broadcast_segment'), segment }),
  z.strictObject({ kind: z.literal('accounts_all') }),
  z.strictObject({ kind: z.literal('accounts_segment'), segment }),
  z.strictObject({ kind: z.literal('accounts_manual'), ids: accountIds.transform(ids => [...new Set(ids)].sort()) }),
  z.strictObject({ kind: z.literal('subscribers_manual'), ids: subscriptionIds.transform(ids => [...new Set(ids.map(id => id.toLowerCase()))].sort()) }),
])
export type ScheduledAudience = z.infer<typeof scheduledAudience>

const time = z.strictObject({
  localTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u),
  utcOffsetMinutes: z.number().int().min(-840).max(840).optional(),
})
export const scheduleCreate = z.strictObject({
  draftId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
  draftRevision: revision,
  time,
  audience: scheduledAudience,
})
export const scheduleChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('edit'), expectedRevision: revision, name: z.string(), content: z.unknown(), audience: scheduledAudience }),
  z.strictObject({ action: z.literal('reschedule'), expectedRevision: revision, time }),
  z.strictObject({ action: z.literal('send_now'), expectedRevision: revision }),
  z.strictObject({ action: z.literal('cancel'), expectedRevision: revision }),
])
export type ScheduleCreate = z.infer<typeof scheduleCreate>
export type ScheduleChange = z.infer<typeof scheduleChange>
export type ScheduleTime = z.infer<typeof time>

export const scheduledMailingsEnabled = (): boolean => process.env.MAILINGS_SCHEDULING_ENABLED === 'true'
