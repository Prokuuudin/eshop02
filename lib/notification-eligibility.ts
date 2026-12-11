/**
 * Delivery rules for admin mass notifications, shared by the send route (authoritative)
 * and the admin page (preview badges only). Pure: no I/O, safe in client bundles.
 *
 * Promo email is a marketing email: it needs a marketing basis — the client's marketing
 * consent or a confirmed newsletter sign-up for the address, as broadcasts read it
 * (lib/admin/broadcast-audience.ts) — and no opt-out, independent of the internal
 * notification settings. Promo in the account (in-app) needs the account's own marketing
 * consent (a newsletter sign-up is an email basis only; an opt-out overrides it, exactly as
 * the client's own account switch shows it) plus the notification settings. Every other
 * type follows the notification settings only, as before.
 */

export const NOTIFICATION_TYPES = ['info', 'success', 'warning', 'promo'] as const
export type NotificationType = typeof NOTIFICATION_TYPES[number]

export type RecipientFlags = {
  email: string
  notificationsSubscribed: boolean
  notificationChannel: string
  marketingConsent: boolean
  /** The address has a confirmed newsletter sign-up (double opt-in done): an email basis only. */
  newsletterSubscribed: boolean
  /** Email is on the marketing suppression list («Рассылки запрещены», unsubscribe link, erasure). */
  marketingSuppressed: boolean
}

export type EmailExclusion = 'no_consent' | 'opted_out' | 'invalid_email' | 'notifications_off' | 'channel'
export type AppExclusion = 'no_consent' | 'opted_out' | 'notifications_off' | 'channel'

export type RecipientPlan = {
  app: boolean
  email: boolean
  appReason: AppExclusion | null
  emailReason: EmailExclusion | null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

export function isDeliverableEmail(email: string): boolean {
  return EMAIL_RE.test(email)
}

const hasApp = (channel: string) => channel === 'app' || channel === 'both'
const hasEmail = (channel: string) => channel === 'email' || channel === 'both'

export function planRecipient(type: NotificationType, u: RecipientFlags): RecipientPlan {
  let appReason: AppExclusion | null = null
  if (type === 'promo' && !u.marketingConsent) appReason = 'no_consent'
  else if (type === 'promo' && u.marketingSuppressed) appReason = 'opted_out'
  else if (!u.notificationsSubscribed) appReason = 'notifications_off'
  else if (!hasApp(u.notificationChannel)) appReason = 'channel'

  let emailReason: EmailExclusion | null = null
  if (type === 'promo') {
    if (!u.marketingConsent && !u.newsletterSubscribed) emailReason = 'no_consent'
  } else if (!u.notificationsSubscribed) emailReason = 'notifications_off'
  else if (!hasEmail(u.notificationChannel)) emailReason = 'channel'
  if (!emailReason && u.marketingSuppressed) emailReason = 'opted_out'
  if (!emailReason && !isDeliverableEmail(u.email)) emailReason = 'invalid_email'

  return { app: appReason === null, email: emailReason === null, appReason, emailReason }
}

/**
 * The admin's channel choice for one send: both (each client's own settings, as before), email
 * only or the account only. It only narrows a plan, never adds a channel: consent, opt-out and
 * the client's notification settings are decided by planRecipient first.
 */
export const NOTIFICATION_CHANNEL_CHOICES = ['both', 'email', 'app'] as const
export type NotificationChannelChoice = typeof NOTIFICATION_CHANNEL_CHOICES[number]

export function isNotificationChannelChoice(value: unknown): value is NotificationChannelChoice {
  return typeof value === 'string' && (NOTIFICATION_CHANNEL_CHOICES as readonly string[]).includes(value)
}

export function narrowPlan(plan: RecipientPlan, choice: NotificationChannelChoice): RecipientPlan {
  return { ...plan, app: plan.app && choice !== 'email', email: plan.email && choice !== 'app' }
}

export type DeliveryCounts = {
  app: number
  email: number
  /** Recipients who get neither channel. */
  none: number
  appExcluded: Record<AppExclusion, number>
  emailExcluded: Record<EmailExclusion, number>
}

export function countPlans(plans: RecipientPlan[]): DeliveryCounts {
  const counts: DeliveryCounts = {
    app: 0, email: 0, none: 0,
    appExcluded: { no_consent: 0, opted_out: 0, notifications_off: 0, channel: 0 },
    emailExcluded: { no_consent: 0, opted_out: 0, invalid_email: 0, notifications_off: 0, channel: 0 },
  }
  for (const plan of plans) {
    if (plan.app) counts.app++
    else if (plan.appReason) counts.appExcluded[plan.appReason]++
    if (plan.email) counts.email++
    else if (plan.emailReason) counts.emailExcluded[plan.emailReason]++
    if (!plan.app && !plan.email) counts.none++
  }
  return counts
}
