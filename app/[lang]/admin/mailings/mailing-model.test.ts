import { describe, expect, it } from 'vitest'
import { marketingAudiences, notificationRedirectQuery, parseMailingStart, segmentMailingHref } from './mailing-model'

const both = { canOpen: true, canMarketingEmail: true, canNotify: true }

const DEFAULT = { scenario: 'marketing', audience: 'marketing_all', segment: 'all', type: 'info', serviceFilter: 'all', promoFilter: 'all' }

describe('parseMailingStart', () => {
  it('defaults to the marketing email to everyone with a basis', () => {
    expect(parseMailingStart({}, both)).toEqual(DEFAULT)
  })

  it('opens a segment broadcast from the Segments link', () => {
    expect(parseMailingStart({ scenario: 'marketing', segment: 'vip' }, both)).toMatchObject({ scenario: 'marketing', audience: 'segment', segment: 'vip' })
  })

  it('opens the service notification with the old page presets', () => {
    expect(parseMailingStart({ scenario: 'notification', type: 'warning', filter: 'email' }, both))
      .toMatchObject({ scenario: 'notification', type: 'warning', serviceFilter: 'email', promoFilter: 'all' })
  })

  it('opens old promo notification links as a marketing send to clients with an account', () => {
    expect(parseMailingStart({ scenario: 'notification', type: 'promo' }, both))
      .toMatchObject({ scenario: 'marketing', audience: 'accounts', type: 'info', promoFilter: 'all' })
    expect(parseMailingStart({ scenario: 'notification', type: 'info', filter: 'promo_email' }, both))
      .toMatchObject({ scenario: 'marketing', audience: 'accounts', promoFilter: 'promo_email', serviceFilter: 'all' })
    expect(parseMailingStart({ audience: 'accounts' }, both)).toMatchObject({ scenario: 'marketing', audience: 'accounts' })
  })

  it('ignores unknown values', () => {
    expect(parseMailingStart({ scenario: 'sms', segment: 'gold', audience: 'everyone', type: 'spam', filter: 'x' }, both)).toEqual(DEFAULT)
    expect(parseMailingStart({ scenario: ['notification', 'marketing'] }, both).scenario).toBe('notification')
  })

  it('never preselects a scenario or audience the user may not use', () => {
    const notifyOnly = { canOpen: true, canMarketingEmail: false, canNotify: true }
    const broadcastOnly = { canOpen: true, canMarketingEmail: true, canNotify: false }
    // Without users.manage the marketing scenario offers only clients with an account.
    expect(parseMailingStart({ scenario: 'marketing', segment: 'vip' }, notifyOnly)).toMatchObject({ scenario: 'marketing', audience: 'accounts' })
    expect(parseMailingStart({ scenario: 'notification' }, broadcastOnly).scenario).toBe('marketing')
    expect(parseMailingStart({ audience: 'accounts' }, broadcastOnly).audience).toBe('marketing_all')
    expect(parseMailingStart({ type: 'promo' }, broadcastOnly)).toMatchObject({ scenario: 'marketing', audience: 'marketing_all' })
    expect(parseMailingStart({}, { canOpen: true, canMarketingEmail: false, canNotify: false }).scenario).toBeNull()
  })
})

describe('marketingAudiences', () => {
  it('offers broadcast audiences with users.manage and accounts with canNotify', () => {
    expect(marketingAudiences({ canMarketingEmail: true, canNotify: true })).toEqual(['marketing_all', 'manual', 'subscribers_no_account', 'segment', 'accounts'])
    expect(marketingAudiences({ canMarketingEmail: false, canNotify: true })).toEqual(['accounts'])
    expect(marketingAudiences({ canMarketingEmail: true, canNotify: false })).toEqual(['marketing_all', 'manual', 'subscribers_no_account', 'segment'])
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
    expect(parseMailingStart(redirected, both)).toMatchObject({ scenario: 'marketing', audience: 'accounts', promoFilter: 'promo_app' })
  })
})
