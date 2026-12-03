import { describe, expect, it, vi, beforeEach } from 'vitest'

// In-memory KeyValueSetting: the double opt-in lives entirely in this table
// (`newsletter:pending:*`, `newsletter:subscriber:*`, `marketing:optout:*`).
type Row = { value: unknown; updatedAt: Date }
const h = vi.hoisted(() => ({ kv: new Map<string, Row>(), clock: { now: new Date('2026-12-03T12:00:00.000Z') } }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/mailer', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/prisma', () => {
  type Where = { key?: string | { in?: string[]; startsWith?: string }; updatedAt?: { lt: Date } }
  const matches = (key: string, row: Row, where: Where) => {
    const k = where.key
    if (typeof k === 'string' && k !== key) return false
    if (k && typeof k === 'object' && k.in && !k.in.includes(key)) return false
    if (k && typeof k === 'object' && k.startsWith && !key.startsWith(k.startsWith)) return false
    if (where.updatedAt && !(row.updatedAt < where.updatedAt.lt)) return false
    return true
  }
  const db = {
    keyValueSetting: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const row = h.kv.get(where.key)
        return row ? { key: where.key, value: structuredClone(row.value) } : null
      },
      findMany: async ({ where }: { where: Where }) =>
        [...h.kv.entries()].filter(([key, row]) => matches(key, row, where)).map(([key, row]) => ({ key, value: structuredClone(row.value) })),
      upsert: async ({ where, create, update }: { where: { key: string }; create: { value: unknown }; update: { value?: unknown } }) => {
        const existing = h.kv.get(where.key)
        const value = existing ? ('value' in update ? update.value : existing.value) : create.value
        h.kv.set(where.key, { value: structuredClone(value), updatedAt: h.clock.now })
        return { key: where.key, value }
      },
      deleteMany: async ({ where }: { where: Where }) => {
        let count = 0
        for (const [key, row] of [...h.kv.entries()]) if (matches(key, row, where)) { h.kv.delete(key); count += 1 }
        return { count }
      },
    },
    user: {
      findMany: async () => [],
      findFirst: async () => null,
      updateMany: async () => ({ count: 0 }),
    },
  }
  return { prisma: { ...db, $transaction: async (run: (tx: typeof db) => Promise<unknown>) => run(db) } }
})

import {
  NEWSLETTER_CONFIRM_TTL_MS,
  checkNewsletterSignupLink,
  confirmNewsletterSignup,
  gcExpiredNewsletterSignups,
  getMarketingConsentedSet,
  requestNewsletterSignup,
  unsubscribeFromMarketing,
} from '@/lib/newsletter-store'
import { hasMarketingConsent } from '@/lib/marketing-suppression'

const EMAIL = 'reader@example.test'
const PENDING = `newsletter:pending:${EMAIL}`
const SUBSCRIBER = `newsletter:subscriber:${EMAIL}`
const OPT_OUT = `marketing:optout:${EMAIL}`

const later = (ms: number) => new Date(h.clock.now.getTime() + ms)
const optOut = (source: string) => h.kv.set(OPT_OUT, { value: { email: EMAIL, optedOutAt: '2026-11-01T00:00:00.000Z', source }, updatedAt: h.clock.now })
const consented = async () => (await getMarketingConsentedSet([EMAIL])).has(EMAIL) || await hasMarketingConsent(EMAIL, 'user_or_newsletter')

async function requestToken(email = EMAIL): Promise<string> {
  const signup = await requestNewsletterSignup(email, h.clock.now)
  if (signup.status !== 'confirmation_required') throw new Error(`unexpected ${signup.status}`)
  return signup.token
}

beforeEach(() => {
  h.kv.clear()
  h.clock.now = new Date('2026-12-03T12:00:00.000Z')
})

describe('footer newsletter double opt-in', () => {
  it('a sign-up request is not consent: no subscriber row, broadcast and pre-SMTP checks see nothing', async () => {
    const token = await requestToken()

    expect(token).toMatch(/^[a-f0-9]{64}$/u)
    expect(h.kv.has(SUBSCRIBER)).toBe(false)
    expect(h.kv.has(PENDING)).toBe(true)
    expect(JSON.stringify(h.kv.get(PENDING)!.value)).not.toContain(token)
    expect(await consented()).toBe(false)
  })

  it('confirming with the emailed token subscribes the address and uses the link up', async () => {
    const token = await requestToken()

    expect(await confirmNewsletterSignup(EMAIL, token, later(60_000))).toBe('confirmed')

    expect(h.kv.has(PENDING)).toBe(false)
    expect(h.kv.get(SUBSCRIBER)!.value).toMatchObject({ email: EMAIL, method: 'double_opt_in', confirmedAt: later(60_000).toISOString(), requestedAt: h.clock.now.toISOString() })
    expect(await consented()).toBe(true)
    // One-time: a second click changes nothing.
    expect(await confirmNewsletterSignup(EMAIL, token, later(120_000))).toBe('invalid')
    expect(h.kv.get(SUBSCRIBER)!.value).toMatchObject({ confirmedAt: later(60_000).toISOString() })
  })

  it('a wrong token is rejected and leaves the request in place', async () => {
    await requestToken()

    expect(await confirmNewsletterSignup(EMAIL, 'f'.repeat(64), later(1000))).toBe('invalid')
    expect(h.kv.has(PENDING)).toBe(true)
    expect(h.kv.has(SUBSCRIBER)).toBe(false)
  })

  it('a link past its lifetime expires: no subscription, the request is removed', async () => {
    const token = await requestToken()

    expect(await checkNewsletterSignupLink(EMAIL, token, later(NEWSLETTER_CONFIRM_TTL_MS + 1))).toBe('expired')
    expect(await confirmNewsletterSignup(EMAIL, token, later(NEWSLETTER_CONFIRM_TTL_MS + 1))).toBe('expired')
    expect(h.kv.has(PENDING)).toBe(false)
    expect(h.kv.has(SUBSCRIBER)).toBe(false)
  })

  it('a new request replaces the earlier link', async () => {
    const first = await requestToken()
    const second = await requestToken()

    expect(await confirmNewsletterSignup(EMAIL, first, later(1000))).toBe('invalid')
    expect(await confirmNewsletterSignup(EMAIL, second, later(1000))).toBe('confirmed')
  })

  it('the read-only link check changes nothing', async () => {
    const token = await requestToken()
    const before = structuredClone([...h.kv.entries()])

    expect(await checkNewsletterSignupLink(EMAIL, token, later(1000))).toBe('valid')
    expect([...h.kv.entries()]).toEqual(before)
  })

  it('addresses are normalized: a mixed-case request and link match one subscriber', async () => {
    const token = await requestToken('  Reader@Example.TEST ')

    expect(await confirmNewsletterSignup('READER@example.test', token, later(1000))).toBe('confirmed')
    expect([...h.kv.keys()]).toEqual([SUBSCRIBER])
  })

  it('a link for a subscribed address does not reveal the subscription', async () => {
    await confirmNewsletterSignup(EMAIL, await requestToken(), later(1000))

    expect(await checkNewsletterSignupLink(EMAIL, 'c'.repeat(64), later(2000))).toBe('invalid')
    expect(await confirmNewsletterSignup(EMAIL, 'c'.repeat(64), later(2000))).toBe('invalid')
  })

  it('an already confirmed address gets no new link', async () => {
    await confirmNewsletterSignup(EMAIL, await requestToken(), later(1000))

    expect(await requestNewsletterSignup(EMAIL, later(2000))).toEqual({ status: 'already_subscribed' })
    expect(h.kv.has(PENDING)).toBe(false)
  })

  describe('opt-out priority', () => {
    it.each(['admin', 'erasure'])('a %s opt-out: no link is issued and nothing is stored', async (source) => {
      optOut(source)

      expect(await requestNewsletterSignup(EMAIL, h.clock.now)).toEqual({ status: 'opted_out' })
      expect(h.kv.has(PENDING)).toBe(false)
    })

    it.each(['admin', 'erasure'])('a %s opt-out set after the request wins at confirmation', async (source) => {
      const token = await requestToken()
      optOut(source)

      expect(await confirmNewsletterSignup(EMAIL, token, later(1000))).toBe('opted_out')
      expect(h.kv.has(SUBSCRIBER)).toBe(false)
      expect(h.kv.has(OPT_OUT)).toBe(true)
      expect(await consented()).toBe(false)
    })

    it('the person\'s own earlier unsubscribe is lifted only by confirming the link', async () => {
      optOut('self_service')
      const token = await requestToken()
      expect(h.kv.has(OPT_OUT)).toBe(true)

      expect(await confirmNewsletterSignup(EMAIL, token, later(1000))).toBe('confirmed')
      expect(h.kv.has(OPT_OUT)).toBe(false)
      expect(h.kv.has(SUBSCRIBER)).toBe(true)
    })
  })

  it.each(['self_service', 'erasure'] as const)('an unsubscribe (%s) also drops an unconfirmed request', async (source) => {
    await requestToken()

    await unsubscribeFromMarketing(EMAIL, source)

    expect(h.kv.has(PENDING)).toBe(false)
    expect(h.kv.has(OPT_OUT)).toBe(true)
  })

  it('footer and blog sign-ups for one address are one record; the confirmed form and text version are kept as evidence', async () => {
    await requestNewsletterSignup(EMAIL, h.clock.now, 'footer')
    const blog = await requestNewsletterSignup(EMAIL.toUpperCase(), h.clock.now, 'blog')
    if (blog.status !== 'confirmation_required') throw new Error('unexpected')
    expect([...h.kv.keys()].filter((key) => key.startsWith('newsletter:pending:'))).toEqual([PENDING])

    expect(await confirmNewsletterSignup(EMAIL, blog.token, h.clock.now)).toBe('confirmed')
    expect(h.kv.get(SUBSCRIBER)!.value).toMatchObject({ method: 'double_opt_in', source: 'blog', textVersion: '2026-12-03' })
    // A second sign-up later does not duplicate the subscriber: the address is already subscribed.
    expect((await requestNewsletterSignup(EMAIL, h.clock.now, 'footer')).status).toBe('already_subscribed')
  })

  it('a request stored before the form was recorded confirms as a footer sign-up', async () => {
    const token = await requestToken()
    const stored = h.kv.get(PENDING)!.value as Record<string, unknown>
    delete stored.source
    expect(await confirmNewsletterSignup(EMAIL, token, h.clock.now)).toBe('confirmed')
    expect(h.kv.get(SUBSCRIBER)!.value).toMatchObject({ source: 'footer' })
  })

  it('cleanup removes only unconfirmed requests older than the link lifetime', async () => {
    await requestToken('old@example.test')
    h.kv.set(SUBSCRIBER, { value: { email: EMAIL, consentAt: '2026-01-01T00:00:00.000Z' }, updatedAt: new Date('2026-01-01T00:00:00.000Z') })
    h.clock.now = later(NEWSLETTER_CONFIRM_TTL_MS + 1)
    await requestToken('fresh@example.test')

    expect(await gcExpiredNewsletterSignups(h.clock.now)).toBe(1)
    expect([...h.kv.keys()].sort()).toEqual(['newsletter:pending:fresh@example.test', SUBSCRIBER])
  })
})
