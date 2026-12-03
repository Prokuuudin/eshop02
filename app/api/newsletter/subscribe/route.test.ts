import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/newsletter-store', () => ({
  requestNewsletterSignup: vi.fn(),
  gcExpiredNewsletterSignups: vi.fn(),
  newsletterSignupSource: (value: unknown) => (value === 'blog' ? 'blog' : 'footer'),
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(), gcRateLimitStore: vi.fn() }))
vi.mock('@/lib/mailer', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/site-url', () => ({ getSiteUrl: vi.fn(() => 'https://shop.example') }))

import { POST } from './route'
import { gcExpiredNewsletterSignups, requestNewsletterSignup } from '@/lib/newsletter-store'
import { checkRateLimit } from '@/lib/rate-limit'
import { sendEmail } from '@/lib/mailer'

const TOKEN = 'a'.repeat(64)
const ALLOWED = { limited: false, remaining: 9, resetAt: 0 }
const LIMITED = { limited: true, remaining: 0, resetAt: Date.now() + 60_000 }

const makePost = (body: Record<string, unknown>): NextRequest =>
  new NextRequest('http://localhost/api/newsletter/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

/** Rate-limit answers by key prefix: the per-IP, global and per-address budgets. */
function limits(answer: { ip?: typeof LIMITED; global?: typeof LIMITED; address?: typeof LIMITED }) {
  vi.mocked(checkRateLimit).mockImplementation(async (key: string) => {
    if (key.startsWith('newsletter:')) return answer.ip ?? ALLOWED
    if (key === 'newsletter-confirm:global') return answer.global ?? ALLOWED
    return answer.address ?? ALLOWED
  })
}

describe('POST /api/newsletter/subscribe', () => {
  afterEach(() => vi.restoreAllMocks())
  beforeEach(() => {
    vi.clearAllMocks()
    limits({})
    vi.mocked(sendEmail).mockResolvedValue(undefined)
    vi.spyOn(Math, 'random').mockReturnValue(0.5) // no opportunistic cleanup unless a test asks for it
    vi.mocked(requestNewsletterSignup).mockResolvedValue({ status: 'confirmation_required', token: TOKEN, expiresAt: new Date('2026-12-05T12:00:00Z') })
  })

  it('rejects when rate limited', async () => {
    limits({ ip: LIMITED })
    const res = await POST(makePost({ email: 'a@b.com', consent: true }))
    expect(res.status).toBe(429)
    const json = await res.json()
    expect(json.error).toBe('rate_limited')
    expect(requestNewsletterSignup).not.toHaveBeenCalled()
  })

  it('rejects an email over the length cap', async () => {
    const longEmail = `${'a'.repeat(155)}@b.com`
    const res = await POST(makePost({ email: longEmail, consent: true }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_email')
    expect(requestNewsletterSignup).not.toHaveBeenCalled()
  })

  it('rejects an invalid email', async () => {
    const res = await POST(makePost({ email: 'not-an-email', consent: true }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_email')
    expect(requestNewsletterSignup).not.toHaveBeenCalled()
  })

  it('rejects when consent is not true', async () => {
    const res = await POST(makePost({ email: 'a@b.com', consent: false }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('consent_required')
    expect(requestNewsletterSignup).not.toHaveBeenCalled()
  })

  it('does not subscribe: it sends a one-time confirmation link in the chosen language', async () => {
    const res = await POST(makePost({ email: 'A@B.com', consent: true, lang: 'ru' }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, status: 'confirmation_sent' })
    expect(requestNewsletterSignup).toHaveBeenCalledWith('a@b.com', expect.any(Date), 'footer')
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const [to, subject, html] = vi.mocked(sendEmail).mock.calls[0]
    expect(to).toBe('a@b.com')
    expect(subject).toBe('Подтвердите подписку на новости — Hairshop Pro')
    expect(html).toContain(`https://shop.example/api/newsletter/confirm?email=a%40b.com&amp;token=${TOKEN}&amp;lang=ru`)
  })

  it.each([['blog', 'blog'], ['footer', 'footer'], ['admin', 'footer'], [undefined, 'footer']] as const)(
    'footer and blog share one sign-up; the form is recorded (source %s -> %s)',
    async (source, stored) => {
      await POST(makePost({ email: 'a@b.com', consent: true, source }))
      expect(requestNewsletterSignup).toHaveBeenCalledWith('a@b.com', expect.any(Date), stored)
    },
  )

  it.each(['lv', 'en'])('writes the email in %s', async (lang) => {
    await POST(makePost({ email: 'a@b.com', consent: true, lang }))
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toMatch(lang === 'lv' ? /^Apstipriniet/u : /^Confirm/u)
  })

  it('falls back to Latvian for an unknown language', async () => {
    await POST(makePost({ email: 'a@b.com', consent: true, lang: 'de' }))
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toMatch(/^Apstipriniet/u)
  })

  it.each(['already_subscribed', 'opted_out'] as const)('%s: no email, and the same answer as a sent link', async (status) => {
    vi.mocked(requestNewsletterSignup).mockResolvedValue({ status })

    const res = await POST(makePost({ email: 'a@b.com', consent: true }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, status: 'confirmation_sent' })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('after the per-address budget no request is stored and no email goes out, silently', async () => {
    limits({ address: LIMITED })

    const res = await POST(makePost({ email: 'a@b.com', consent: true }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, status: 'confirmation_sent' })
    expect(requestNewsletterSignup).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('counts the per-address budget on a hash, never the plain address', async () => {
    await POST(makePost({ email: 'Someone@Example.test', consent: true }))
    const keys = vi.mocked(checkRateLimit).mock.calls.map((call) => call[0])
    expect(keys.join(' ')).not.toMatch(/someone|example/iu)
    expect(vi.mocked(checkRateLimit).mock.calls.find((call) => /^newsletter-confirm:[a-f0-9]{32}$/u.test(call[0]))?.[1])
      .toEqual({ windowMs: 24 * 60 * 60 * 1000, maxAttempts: 3 })
  })

  it('the global hourly budget stops all confirmation emails with 429', async () => {
    limits({ global: LIMITED })

    const res = await POST(makePost({ email: 'a@b.com', consent: true }))

    expect(res.status).toBe(429)
    expect(requestNewsletterSignup).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('opportunistic cleanup of expired requests never breaks the sign-up', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.01)
    vi.mocked(gcExpiredNewsletterSignups).mockRejectedValue(new Error('db busy'))

    const res = await POST(makePost({ email: 'a@b.com', consent: true }))

    expect(res.status).toBe(200)
    expect(gcExpiredNewsletterSignups).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('a failed email is reported as 502 so the form can say so', async () => {
    vi.mocked(sendEmail).mockRejectedValue(new Error('smtp down'))
    const res = await POST(makePost({ email: 'a@b.com', consent: true }))
    expect(res.status).toBe(502)
    expect((await res.json()).error).toBe('send_failed')
  })
})
