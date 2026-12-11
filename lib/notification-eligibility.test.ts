import { describe, expect, it } from 'vitest'
import { countPlans, isNotificationChannelChoice, narrowPlan, planRecipient, type RecipientFlags } from '@/lib/notification-eligibility'

const client = (overrides: Partial<RecipientFlags> = {}): RecipientFlags => ({
  email: 'client@example.com', notificationsSubscribed: false, notificationChannel: 'app',
  marketingConsent: false, newsletterSubscribed: false, marketingSuppressed: false, ...overrides,
})

describe('planRecipient — promo', () => {
  it.each([
    // [case, flags, app, email, appReason, emailReason]
    ['defaults: nothing', {}, false, false, 'no_consent', 'no_consent'],
    ['consent, notifications off: email only', { marketingConsent: true }, false, true, 'notifications_off', null],
    ['consent, notifications on via app: both', { marketingConsent: true, notificationsSubscribed: true }, true, true, null, null],
    ['consent, email-only channel: no in-app', { marketingConsent: true, notificationsSubscribed: true, notificationChannel: 'email' }, false, true, 'channel', null],
    ['consent but opted out: nothing (the opt-out overrides consent on both channels)', { marketingConsent: true, notificationsSubscribed: true, marketingSuppressed: true }, false, false, 'opted_out', 'opted_out'],
    ['no consent, notifications on: nothing', { notificationsSubscribed: true, notificationChannel: 'both' }, false, false, 'no_consent', 'no_consent'],
    ['consent, invalid email', { marketingConsent: true, email: 'broken' }, false, false, 'notifications_off', 'invalid_email'],
    // A confirmed newsletter sign-up is a basis for the email, never for the in-app promo.
    ['newsletter only: email, no in-app', { newsletterSubscribed: true, notificationsSubscribed: true, notificationChannel: 'both' }, false, true, 'no_consent', null],
    ['newsletter only, notifications off: email', { newsletterSubscribed: true }, false, true, 'no_consent', null],
    ['newsletter but opted out: nothing', { newsletterSubscribed: true, marketingSuppressed: true }, false, false, 'no_consent', 'opted_out'],
    ['newsletter, invalid email: nothing', { newsletterSubscribed: true, email: 'broken' }, false, false, 'no_consent', 'invalid_email'],
  ] as const)('%s', (_label, flags, app, email, appReason, emailReason) => {
    expect(planRecipient('promo', client(flags))).toEqual({ app, email, appReason, emailReason })
  })
})

describe('planRecipient — other types keep following the notification settings', () => {
  it.each(['info', 'success', 'warning'] as const)('%s ignores marketing consent', (type) => {
    expect(planRecipient(type, client({ marketingConsent: true }))).toMatchObject({ app: false, email: false, emailReason: 'notifications_off' })
    expect(planRecipient(type, client({ newsletterSubscribed: true }))).toMatchObject({ app: false, email: false, emailReason: 'notifications_off' })
    expect(planRecipient(type, client({ notificationsSubscribed: true, notificationChannel: 'both' }))).toMatchObject({ app: true, email: true })
    expect(planRecipient(type, client({ notificationsSubscribed: true, notificationChannel: 'app' }))).toMatchObject({ app: true, email: false, emailReason: 'channel' })
    expect(planRecipient(type, client({ notificationsSubscribed: true, notificationChannel: 'email', marketingSuppressed: true }))).toMatchObject({ email: false, emailReason: 'opted_out' })
  })
})

describe('countPlans', () => {
  it('counts each channel and each reason exactly once', () => {
    const counts = countPlans([
      planRecipient('promo', client()),
      planRecipient('promo', client({ marketingConsent: true })),
      planRecipient('promo', client({ marketingConsent: true, notificationsSubscribed: true, marketingSuppressed: true })),
    ])
    expect(counts).toEqual({
      app: 0, email: 1, none: 2,
      appExcluded: { no_consent: 1, opted_out: 1, notifications_off: 1, channel: 0 },
      emailExcluded: { no_consent: 1, opted_out: 1, invalid_email: 0, notifications_off: 0, channel: 0 },
    })
  })
})

describe('narrowPlan — the admin channel choice only narrows', () => {
  const full = { app: true, email: true, appReason: null, emailReason: null }
  const none = { app: false, email: false, appReason: 'channel' as const, emailReason: 'no_consent' as const }
  it('keeps the plan for both, drops the other channel for email or app', () => {
    expect(narrowPlan(full, 'both')).toEqual(full)
    expect(narrowPlan(full, 'email')).toMatchObject({ app: false, email: true })
    expect(narrowPlan(full, 'app')).toMatchObject({ app: true, email: false })
  })
  it('never adds a channel the client plan does not have', () => {
    for (const choice of ['both', 'email', 'app'] as const) {
      expect(narrowPlan(none, choice)).toEqual(none)
    }
  })
  it('accepts only the three choices', () => {
    expect(['both', 'email', 'app'].every(isNotificationChannelChoice)).toBe(true)
    expect([undefined, '', 'sms', 'BOTH', 1].some(isNotificationChannelChoice)).toBe(false)
  })
})
