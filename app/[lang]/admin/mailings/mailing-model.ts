import type { Segment } from '../customers/segments/segment-model'
import { NOTIFICATION_TYPES, type NotificationType } from '@/lib/notification-eligibility'
import type { MailingCapabilities } from '@/lib/mailings/capabilities'

/** «Рекламное письмо» (/api/admin/broadcast) or «Уведомление клиентам» (/api/admin/notifications/send). */
export type MailingScenario = 'marketing' | 'notification'
export type MarketingAudienceChoice = 'marketing_all' | 'manual' | 'subscribers_no_account' | 'segment'
export type MarketingSegmentChoice = 'all' | Segment
/** Client-safe copy of CUSTOMER_SEGMENTS (lib/admin/customer-segments.ts imports Prisma). */
export const MAILING_SEGMENTS: readonly Segment[] = ['vip', 'regular', 'new', 'inactive']
export type NotificationFilter = 'all' | 'email' | 'app' | 'both' | 'disabled' | 'promo_email' | 'promo_app'

export const NOTIFICATION_FILTERS: readonly NotificationFilter[] = ['all', 'email', 'app', 'both', 'disabled', 'promo_email', 'promo_app']
const MARKETING_AUDIENCES: readonly MarketingAudienceChoice[] = ['marketing_all', 'manual', 'subscribers_no_account', 'segment']

/** The promo filters list who may receive promo: they only make sense with the type promo. */
export const isPromoFilter = (filter: NotificationFilter): boolean => filter === 'promo_email' || filter === 'promo_app'

export type MailingStart = {
  /** null when the user may use no scenario (the page then explains it). */
  scenario: MailingScenario | null
  audience: MarketingAudienceChoice
  segment: MarketingSegmentChoice
  type: NotificationType
  filter: NotificationFilter
}

type Query = Record<string, string | string[] | undefined>
const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

/**
 * The scenario and presets a link opens the centre with (`?scenario=marketing&segment=vip`,
 * `?scenario=notification&type=promo&filter=promo_email`). Unknown values fall back to the
 * defaults; a scenario the user may not use is never preselected.
 */
export function parseMailingStart(query: Query, caps: MailingCapabilities): MailingStart {
  const allowed: MailingScenario[] = [
    ...(caps.canMarketingEmail ? ['marketing' as const] : []),
    ...(caps.canNotify ? ['notification' as const] : []),
  ]
  const requested = one(query.scenario)
  const scenario = allowed.find((s) => s === requested) ?? allowed[0] ?? null

  const segmentParam = one(query.segment)
  const segment: MarketingSegmentChoice = segmentParam && (MAILING_SEGMENTS as readonly string[]).includes(segmentParam)
    ? segmentParam as Segment
    : 'all'
  const audienceParam = one(query.audience)
  const audience: MarketingAudienceChoice = segmentParam && segment !== 'all'
    ? 'segment'
    : MARKETING_AUDIENCES.find((a) => a === audienceParam) ?? 'marketing_all'

  const filterParam = one(query.filter)
  const filter = NOTIFICATION_FILTERS.find((f) => f === filterParam) ?? 'all'
  const typeParam = one(query.type)
  const requestedType = NOTIFICATION_TYPES.find((t) => t === typeParam) ?? 'info'
  // A promo filter and a non-promo type contradict each other: the filter wins, as on the old page.
  const type: NotificationType = isPromoFilter(filter) ? 'promo' : requestedType

  return { scenario, audience, segment, type, filter }
}

/** Where the centre is (unprefixed; localize it with the current language). */
export const MAILINGS_PATH = '/admin/mailings'

/**
 * The old notification page address (/admin/notifications/send) leads to the centre with the
 * notification scenario; its presets (type, filter) are kept, other parameters dropped.
 */
export function notificationRedirectQuery(query: Query): string {
  const params = new URLSearchParams({ scenario: 'notification' })
  for (const key of ['type', 'filter'] as const) {
    const value = one(query[key])
    if (value) params.set(key, value)
  }
  return params.toString()
}

/** The Segments page link: a marketing email to the selected segment tab («all» = the default audience). */
export function segmentMailingHref(tab: MarketingSegmentChoice): string {
  const params = new URLSearchParams({ scenario: 'marketing' })
  if (tab !== 'all') params.set('segment', tab)
  return `${MAILINGS_PATH}?${params.toString()}`
}
