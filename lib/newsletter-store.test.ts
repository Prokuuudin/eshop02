import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import {
  marketingUnsubToken,
  verifyMarketingUnsubToken,
  marketingUnsubUrl,
  marketingUnsubAvailable,
} from '@/lib/newsletter-store'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEWSLETTER_UNSUB_SECRET', 'test-only-unsubscribe-secret')
})

afterEach(() => vi.unstubAllEnvs())

describe('marketing unsubscribe token', () => {
  it('verifies its own token and is case-insensitive on email', () => {
    const t = marketingUnsubToken('User@Test.com')
    expect(verifyMarketingUnsubToken('user@test.com', t)).toBe(true)
    expect(verifyMarketingUnsubToken('USER@TEST.COM', t)).toBe(true)
  })

  it('rejects a forged or mismatched token', () => {
    expect(verifyMarketingUnsubToken('user@test.com', 'deadbeef')).toBe(false)
    expect(verifyMarketingUnsubToken('user@test.com', marketingUnsubToken('other@test.com'))).toBe(false)
  })

  it('builds an unsubscribe URL with a matching token and lowercased email', () => {
    const url = marketingUnsubUrl('User@Test.com', 'https://shop.example')
    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/api/newsletter/unsubscribe')
    const email = parsed.searchParams.get('email') ?? ''
    const token = parsed.searchParams.get('token') ?? ''
    expect(email).toBe('user@test.com')
    expect(verifyMarketingUnsubToken(email, token)).toBe(true)
  })

  it('fails closed in production when the dedicated secret is missing', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEWSLETTER_UNSUB_SECRET', '')
    vi.stubEnv('SMTP_PASS', 'must-not-be-used')

    expect(() => marketingUnsubToken('user@test.com')).toThrow(
      'NEWSLETTER_UNSUB_SECRET is required in production'
    )
    expect(() => verifyMarketingUnsubToken('user@test.com', 'anything')).toThrow(
      'NEWSLETTER_UNSUB_SECRET is required in production'
    )
  })

  it('reports availability so callers can answer 503 before doing any work', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEWSLETTER_UNSUB_SECRET', '')
    expect(marketingUnsubAvailable()).toBe(false)

    vi.stubEnv('NEWSLETTER_UNSUB_SECRET', 'configured-secret')
    expect(marketingUnsubAvailable()).toBe(true)
  })
})
