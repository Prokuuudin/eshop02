import type { Segment } from '../customers/segments/segment-model'
import type { NotificationType } from '@/lib/notification-eligibility'
import type { MailingCapabilities } from '@/lib/mailings/capabilities'

/**
 * «Рекламная рассылка» (marketing: /api/admin/broadcast, or /api/admin/notifications/send with
 * type promo for the audience «клиенты с аккаунтом») or «Служебное уведомление»
 * (/api/admin/notifications/send with a service type). The audience decides the mechanism.
 */
export type MailingScenario = 'marketing' | 'notification'
/** The broadcast audiences, and `accounts` (clients with an account: email and/or the account). */
export type MarketingAudienceChoice = 'marketing_all' | 'manual' | 'subscribers_no_account' | 'segment' | 'accounts'
export type MarketingSegmentChoice = 'all' | Segment
/** Client-safe copy of CUSTOMER_SEGMENTS (lib/admin/customer-segments.ts imports Prisma). */
export const MAILING_SEGMENTS: readonly Segment[] = ['vip', 'regular', 'new', 'inactive']
/** Filters of /api/admin/notifications/recipients (`delivery`). */
export type NotificationFilter = 'all' | 'email' | 'app' | 'both' | 'disabled' | 'promo_email' | 'promo_app'
/** Service notifications: never promo (advertising goes through «Рекламная рассылка»). */
export type ServiceNotificationType = Exclude<NotificationType, 'promo'>
export type ServiceFilter = Extract<NotificationFilter, 'all' | 'email' | 'app' | 'both' | 'disabled'>
/** The account list of a marketing send: everyone, or who may receive promo by email / in the account. */
export type PromoFilter = Extract<NotificationFilter, 'all' | 'promo_email' | 'promo_app'>

export const SERVICE_TYPES: readonly ServiceNotificationType[] = ['info', 'success', 'warning']
export const SERVICE_FILTERS: readonly ServiceFilter[] = ['all', 'email', 'app', 'both', 'disabled']
export const PROMO_FILTERS: readonly PromoFilter[] = ['all', 'promo_email', 'promo_app']
/** The broadcast audiences (need users.manage, as /api/admin/broadcast). */
export const BROADCAST_AUDIENCES: readonly MarketingAudienceChoice[] = ['marketing_all', 'manual', 'subscribers_no_account', 'segment']

export type MailingStart = {
  /** null when the user may use no scenario (the page then explains it). */
  scenario: MailingScenario | null
  audience: MarketingAudienceChoice
  segment: MarketingSegmentChoice
  type: ServiceNotificationType
  serviceFilter: ServiceFilter
  promoFilter: PromoFilter
}

type Query = Record<string, string | string[] | undefined>
const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)
const pick = <T extends string>(list: readonly T[], value: string | undefined): T | undefined => list.find((item) => item === value)

/** The marketing audiences this user may choose (the routes behind them check again). */
export function marketingAudiences(caps: Pick<MailingCapabilities, 'canMarketingEmail' | 'canNotify'>): MarketingAudienceChoice[] {
  return [...(caps.canMarketingEmail ? BROADCAST_AUDIENCES : []), ...(caps.canNotify ? ['accounts' as const] : [])]
}

/**
 * The scenario and presets a link opens the centre with (`?scenario=marketing&segment=vip`,
 * `?scenario=notification&type=warning&filter=email`). Unknown values fall back to the defaults;
 * a scenario or audience the user may not use is never preselected. Old promo notification links
 * (`type=promo`, promo filters) open the marketing scenario with the audience «клиенты с аккаунтом».
 */
export function parseMailingStart(query: Query, caps: MailingCapabilities): MailingStart {
  const audiences = marketingAudiences(caps)
  const allowed: MailingScenario[] = [
    ...(audiences.length ? ['marketing' as const] : []),
    ...(caps.canNotify ? ['notification' as const] : []),
  ]

  const filterParam = one(query.filter)
  const promoFilter = pick(PROMO_FILTERS, filterParam) ?? 'all'
  const oldPromo = one(query.type) === 'promo' || promoFilter !== 'all'
  const requested = oldPromo && audiences.includes('accounts') ? 'marketing' : one(query.scenario)
  const scenario = allowed.find((s) => s === requested) ?? allowed[0] ?? null

  const segmentParam = one(query.segment)
  const segment: MarketingSegmentChoice = pick(MAILING_SEGMENTS, segmentParam) ?? 'all'
  const requestedAudience: MarketingAudienceChoice | undefined = oldPromo
    ? 'accounts'
    : segment !== 'all' ? 'segment' : pick(audiences, one(query.audience))
  const audience = audiences.find((a) => a === requestedAudience) ?? audiences[0] ?? 'marketing_all'

  return {
    scenario,
    audience,
    segment,
    type: pick(SERVICE_TYPES, one(query.type)) ?? 'info',
    serviceFilter: pick(SERVICE_FILTERS, filterParam) ?? 'all',
    promoFilter,
  }
}

/** Where the centre is (unprefixed; localize it with the current language). */
export const MAILINGS_PATH = '/admin/mailings'

/**
 * The old notification page address (/admin/notifications/send) leads to the centre with the
 * notification scenario; its presets (type, filter) are kept, other parameters dropped. A promo
 * preset then opens the marketing scenario (parseMailingStart).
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
