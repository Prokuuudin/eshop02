import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/newsletter-store', () => ({ checkNewsletterSignupLink: vi.fn(), confirmNewsletterSignup: vi.fn() }))

import { GET, POST } from './route'
import { checkNewsletterSignupLink, confirmNewsletterSignup } from '@/lib/newsletter-store'

const TOKEN = 'b'.repeat(64)
const EMAIL = 'reader@example.test'

const get = (query: string) => GET(new NextRequest(`http://localhost/api/newsletter/confirm?${query}`))
const post = (fields: Record<string, string>) => {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return POST(new NextRequest('http://localhost/api/newsletter/confirm', { method: 'POST', body: form }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(checkNewsletterSignupLink).mockResolvedValue('valid')
  vi.mocked(confirmNewsletterSignup).mockResolvedValue('confirmed')
})

describe('GET /api/newsletter/confirm (the link in the email)', () => {
  it('shows a confirm button and does not confirm (mail scanners open links)', async () => {
    const res = await get(`email=${encodeURIComponent(EMAIL)}&token=${TOKEN}&lang=lv`)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    const html = await res.text()
    expect(html).toContain('<form method="post" action="/api/newsletter/confirm">')
    expect(html).toContain('Apstiprināt abonēšanu')
    expect(html).toContain(`value="${TOKEN}"`)
    expect(checkNewsletterSignupLink).toHaveBeenCalledWith(EMAIL, TOKEN)
    expect(confirmNewsletterSignup).not.toHaveBeenCalled()
  })

  it.each([
    ['expired', 410, 'Срок действия ссылки истёк'],
    ['invalid', 400, 'Ссылка недействительна'],
  ] as const)('a %s link shows its page without a button', async (state, status, text) => {
    vi.mocked(checkNewsletterSignupLink).mockResolvedValue(state)

    const res = await get(`email=${encodeURIComponent(EMAIL)}&token=${TOKEN}&lang=ru`)

    expect(res.status).toBe(status)
    const html = await res.text()
    expect(html).toContain(text)
    expect(html).not.toContain('<form')
  })

  it('a malformed token or email never reaches the store', async () => {
    expect((await get(`email=${encodeURIComponent(EMAIL)}&token=short&lang=en`)).status).toBe(400)
    expect((await get(`email=nope&token=${TOKEN}`)).status).toBe(400)
    expect(checkNewsletterSignupLink).not.toHaveBeenCalled()
  })

  it('escapes the address in the page', async () => {
    const res = await get(`email=${encodeURIComponent('"><script>x@y.zz')}&token=${TOKEN}&lang=en`)
    const html = await res.text()
    expect(html).not.toContain('<script>')
  })
})

describe('POST /api/newsletter/confirm (the button)', () => {
  it.each([
    ['confirmed', 200, 'Subscription confirmed'],
    ['expired', 410, 'This link has expired'],
    ['invalid', 400, 'This link is invalid'],
    ['opted_out', 403, 'Subscription not possible'],
  ] as const)('%s → %s', async (outcome, status, text) => {
    vi.mocked(confirmNewsletterSignup).mockResolvedValue(outcome)

    const res = await post({ email: 'Reader@Example.test', token: TOKEN, lang: 'en' })

    expect(res.status).toBe(status)
    expect(await res.text()).toContain(text)
    expect(confirmNewsletterSignup).toHaveBeenCalledWith(EMAIL, TOKEN)
  })

  it('a store failure answers with a generic page, not a crash', async () => {
    vi.mocked(confirmNewsletterSignup).mockRejectedValue(new Error('db down'))
    const res = await post({ email: EMAIL, token: TOKEN, lang: 'lv' })
    expect(res.status).toBe(500)
    expect(await res.text()).toContain('Pakalpojums īslaicīgi nav pieejams')
  })

  it('without a valid token nothing is confirmed', async () => {
    const res = await post({ email: EMAIL, token: 'x' })
    expect(res.status).toBe(400)
    expect(confirmNewsletterSignup).not.toHaveBeenCalled()
  })
})
