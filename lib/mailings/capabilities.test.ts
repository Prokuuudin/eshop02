import { describe, expect, it } from 'vitest'
import { mailingCapabilities } from './capabilities'

describe('mailingCapabilities', () => {
  it('gives a platform admin (and a Super Admin) both scenarios', () => {
    const all = { canOpen: true, canMarketingEmail: true, canNotify: true }
    expect(mailingCapabilities({ platformRole: 'admin' })).toEqual(all)
    expect(mailingCapabilities({ platformRole: 'admin', superAdmin: true })).toEqual(all)
  })

  it('gives a staff manager nothing: neither marketing.manage nor users.manage', () => {
    expect(mailingCapabilities({ platformRole: 'customer', teamRole: 'manager' })).toEqual({ canOpen: false, canMarketingEmail: false, canNotify: false })
  })

  it('gives customers, B2B company owners and anonymous users nothing', () => {
    const none = { canOpen: false, canMarketingEmail: false, canNotify: false }
    expect(mailingCapabilities({ platformRole: 'customer' })).toEqual(none)
    expect(mailingCapabilities({ platformRole: 'customer', teamRole: 'admin' })).toEqual(none)
    expect(mailingCapabilities(null)).toEqual(none)
  })
})
