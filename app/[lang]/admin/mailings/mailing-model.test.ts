import { describe, expect, it } from 'vitest'
import { notificationRedirectQuery, parseMailingStart, segmentMailingHref } from './mailing-model'

const both = { canOpen: true, canMarketingEmail: true, canNotify: true }

describe('parseMailingStart', () => {
  it('defaults to the marketing email to everyone with a basis', () => {
    expect(parseMailingStart({}, both)).toEqual({ scenario: 'marketing', audience: 'marketing_all', segment: 'all', type: 'info', filter: 'all' })
  })

  it('opens a segment broadcast from the Segments link', () => {
    expect(parseMailingStart({ scenario: 'marketing', segment: 'vip' }, both)).toMatchObject({ scenario: 'marketing', audience: 'segment', segment: 'vip' })
  })

  it('opens the notification scenario with the old page presets; a promo filter forces promo', () => {
    expect(parseMailingStart({ scenario: 'notification', type: 'warning' }, both)).toMatchObject({ scenario: 'notification', type: 'warning', filter: 'all' })
    expect(parseMailingStart({ scenario: 'notification', type: 'info', filter: 'promo_email' }, both)).toMatchObject({ type: 'promo', filter: 'promo_email' })
  })

  it('ignores unknown values', () => {
    expect(parseMailingStart({ scenario: 'sms', segment: 'gold', audience: 'everyone', type: 'spam', filter: 'x' }, both))
      .toEqual({ scenario: 'marketing', audience: 'marketing_all', segment: 'all', type: 'info', filter: 'all' })
    expect(parseMailingStart({ scenario: ['notification', 'marketing'] }, both).scenario).toBe('notification')
  })

  it('never preselects a scenario the user may not use', () => {
    expect(parseMailingStart({ scenario: 'marketing' }, { canOpen: true, canMarketingEmail: false, canNotify: true }).scenario).toBe('notification')
    expect(parseMailingStart({ scenario: 'notification' }, { canOpen: true, canMarketingEmail: true, canNotify: false }).scenario).toBe('marketing')
    expect(parseMailingStart({}, { canOpen: true, canMarketingEmail: false, canNotify: false }).scenario).toBeNull()
  })
})

describe('MAILING_SEGMENTS', () => {
  it('matches the server segment list', async () => {
    process.env.DATABASE_URL ??= 'postgresql://user:pass@localhost:5432/test'
    const { CUSTOMER_SEGMENTS } = await import('@/lib/admin/customer-segments')
    const { MAILING_SEGMENTS } = await import('./mailing-model')
    expect([...MAILING_SEGMENTS]).toEqual([...CUSTOMER_SEGMENTS])
  })
})

describe('links into the centre', () => {
  it('keeps the old notification page presets and drops the rest', () => {
    expect(notificationRedirectQuery({})).toBe('scenario=notification')
    expect(notificationRedirectQuery({ type: 'promo', filter: 'promo_email', other: 'x' })).toBe('scenario=notification&type=promo&filter=promo_email')
    expect(notificationRedirectQuery({ type: ['warning', 'info'], scenario: 'marketing' })).toBe('scenario=notification&type=warning')
  })

  it('keeps the selected segment tab; the redirect target opens it preselected', () => {
    expect(segmentMailingHref('all')).toBe('/admin/mailings?scenario=marketing')
    expect(segmentMailingHref('inactive')).toBe('/admin/mailings?scenario=marketing&segment=inactive')
    const query = Object.fromEntries(new URLSearchParams(segmentMailingHref('vip').split('?')[1]))
    expect(parseMailingStart(query, both)).toMatchObject({ scenario: 'marketing', audience: 'segment', segment: 'vip' })
    const redirected = Object.fromEntries(new URLSearchParams(notificationRedirectQuery({ type: 'promo', filter: 'promo_app' })))
    expect(parseMailingStart(redirected, both)).toMatchObject({ scenario: 'notification', type: 'promo', filter: 'promo_app' })
  })
})
