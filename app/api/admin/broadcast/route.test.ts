import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

// Staged-transaction harness for the audit rows (published only on success,
// one transaction at a time, as the batch advisory lock guarantees). SMTP is
// mocked — no real email is sent.

type Audit = { actorId: string; action: string; entityType: string; entityId: string; requestId?: string; after?: unknown }

const h = vi.hoisted(() => ({
  audits: [] as Audit[],
  queue: Promise.resolve() as Promise<unknown>,
  appendServerAudit: vi.fn(),
  findAsset: vi.fn(),
  findAssets: vi.fn(),
  findMailSend: vi.fn(),
}))

vi.mock('@/lib/marketing-suppression', async () => (await import('@/tests/helpers/marketing-suppression-mock')).marketingSuppressionPassthrough())
vi.mock('server-only', () => ({}))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))
vi.mock('@/lib/server-auth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: h.appendServerAudit }))
vi.mock('@/lib/mailer', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/site-url', () => ({ getSiteUrl: vi.fn(() => 'https://shop.test') }))
vi.mock('@/lib/newsletter-store', () => ({
  getMarketingOptedOutSet: vi.fn(),
  getMarketingConsentedSet: vi.fn(),
  marketingUnsubAvailable: vi.fn(() => true),
  marketingUnsubUrl: vi.fn((email: string) => `https://shop.test/api/newsletter/unsubscribe?email=${encodeURIComponent(email)}&token=signed`),
}))
vi.mock('@/lib/admin/customer-segments', () => ({
  CUSTOMER_SEGMENTS: ['vip', 'regular', 'new', 'inactive'],
}))
// The SQL of the audience is covered on a real database (tests/integration/broadcast-audience-postgres).
vi.mock('@/lib/admin/broadcast-audience', () => ({
  BROADCAST_LISTS: ['marketing_all', 'subscribers_no_account'],
  broadcastAudienceKey: (a: { segment?: string; list?: string }) => a.list ?? a.segment ?? 'all',
  getBroadcastRecipients: vi.fn(),
  getBroadcastAudienceCount: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    mailSend: { findFirst: h.findMailSend },
    mediaAsset: { findUnique: h.findAsset, findMany: h.findAssets },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const previous = h.queue
      let release = (): void => undefined
      h.queue = new Promise<void>((resolve) => { release = resolve })
      await previous
      try {
        const staged = structuredClone(h.audits)
        const tx = {
          _audits: staged,
          $executeRaw: async () => 0,
          auditLog: {
            findMany: async ({ where }: { where: { requestId: string; action: { in: string[] } } }) =>
              staged.filter((a) => a.requestId === where.requestId && where.action.in.includes(a.action)),
          },
        }
        const result = await run(tx)
        h.audits = staged
        return result
      } finally {
        release()
      }
    },
  },
}))

import { sendEmail } from '@/lib/mailer'
import { getMarketingConsentedSet, getMarketingOptedOutSet, marketingUnsubAvailable, marketingUnsubUrl } from '@/lib/newsletter-store'
import { requireAdmin } from '@/lib/server-auth'
import { getSiteUrl } from '@/lib/site-url'
import { POST } from './route'
import { getBroadcastAudienceCount, getBroadcastRecipients } from '@/lib/admin/broadcast-audience'

type Recipient = { email: string; firstName: string; lastName: string }

function send(payload: Record<string, unknown>, key?: string): Promise<Response> {
  return POST(new NextRequest('https://shop.test/api/admin/broadcast', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(payload),
  }))
}
const request = (recipients: Recipient[], key?: string) =>
  send({ recipients, subject: 'Hello {first_name}', body: 'Private message for {first_name} {last_name}' }, key)

const THREE: Recipient[] = [
  { email: 'opted@test.com', firstName: 'Opted', lastName: 'Out' },
  { email: 'fail@test.com', firstName: 'Fail', lastName: 'One' },
  { email: 'ok@test.com', firstName: 'Ok', lastName: 'Two' },
]
const actions = () => h.audits.map((a) => a.action)
const writeAudit = async (tx: { _audits: Audit[] }, _req: NextRequest, actor: { id: string }, input: Omit<Audit, 'actorId'>) => {
  tx._audits.push({ actorId: actor.id, ...input })
}

beforeEach(() => {
  vi.clearAllMocks()
  h.audits = []
  h.queue = Promise.resolve()
  h.findMailSend.mockResolvedValue(null)
  h.appendServerAudit.mockImplementation(writeAudit)
  h.findAsset.mockResolvedValue({ size: 128, mimeType: 'image/png' })
  h.findAssets.mockImplementation(async ({ where }: { where: { name: { in: string[] } } }) =>
    where.name.in.map((name) => ({ name, size: 128, mimeType: name.endsWith('.jpg') ? 'image/jpeg' : 'image/png' })))
  vi.mocked(requireAdmin).mockResolvedValue({ id: 'admin', email: 'admin@test.com' } as never)
  vi.mocked(getMarketingOptedOutSet).mockResolvedValue(new Set())
  // Everyone consented unless a test says otherwise.
  vi.mocked(getMarketingConsentedSet).mockImplementation(async (emails: string[]) => new Set(emails.map((e) => e.trim().toLowerCase())))
  vi.mocked(sendEmail).mockResolvedValue(undefined)
  vi.mocked(getBroadcastRecipients).mockResolvedValue([])
  vi.mocked(getBroadcastAudienceCount).mockResolvedValue({ candidates: 0, noBasis: 0, optedOut: 0, undeliverable: 0, eligible: 0 })
  vi.mocked(marketingUnsubAvailable).mockReturnValue(true)
})

describe('POST /api/admin/broadcast email lifecycle', () => {
  it('refuses legacy delivery after a campaign was journaled', async () => {
    h.findMailSend.mockResolvedValueOnce({ id: 'existing-send' })
    const res = await request(THREE)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'mail_send_requires_reconciliation' })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(h.audits).toHaveLength(0)
  })

  it('requires admin authorization before delivery', async () => {
    vi.mocked(requireAdmin).mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    const res = await request([{ email: 'a@test.com', firstName: 'A', lastName: 'One' }])
    expect(res.status).toBe(403)
    expect(sendEmail).not.toHaveBeenCalled()
    expect(h.audits).toHaveLength(0)
  })

  it('personalizes each delivery without leaking another recipient and includes signed unsubscribe metadata', async () => {
    await request([
      { email: 'anna@test.com', firstName: 'Anna', lastName: 'One' },
      { email: 'boris@test.com', firstName: 'Boris', lastName: 'Two' },
    ])

    expect(sendEmail).toHaveBeenCalledTimes(2)
    const anna = vi.mocked(sendEmail).mock.calls.find(([to]) => to === 'anna@test.com')!
    expect(anna[1]).toBe('Hello Anna')
    expect(anna[2]).toContain('Private message for Anna One')
    expect(anna[2]).not.toContain('Boris')
    expect(anna[2]).not.toContain('boris@test.com')
    expect(anna[2]).toContain('token=signed')
    expect(anna[2]).not.toContain('<img')
    expect(h.findAsset).not.toHaveBeenCalled()
    expect(anna[3]).toEqual({ listUnsubscribeUrl: expect.stringContaining('token=signed'), text: expect.stringContaining('Private message for Anna One') })
    expect(anna[2]).toContain('>Отписаться от рекламных писем</a>')
    expect(anna[3]?.text).toContain('Unsubscribe from marketing emails')
    expect(marketingUnsubUrl).toHaveBeenCalledWith('anna@test.com', 'https://shop.test')
  })

  it('honours opt-out and reports partial SMTP failures without retrying other recipients twice', async () => {
    vi.mocked(getMarketingOptedOutSet).mockResolvedValue(new Set(['opted@test.com']))
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('smtp down')).mockResolvedValueOnce(undefined)

    const res = await request(THREE)

    expect(await res.json()).toEqual({ ok: true, sent: 1, failed: 1, skipped: 1, optedOut: 1, noConsent: 0, failedEmails: ['fail@test.com'] })
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(sendEmail).not.toHaveBeenCalledWith('opted@test.com', expect.anything(), expect.anything(), expect.anything())
  })

  it('sends one email per address, whatever the number of accounts or bases for it', async () => {
    const res = await request([
      { email: 'salon@test.com', firstName: 'A', lastName: 'One' },
      { email: 'Salon@Test.com', firstName: 'B', lastName: 'Two' },
      { email: 'other@test.com', firstName: 'C', lastName: 'Three' },
    ])
    expect((await res.json()).sent).toBe(2)
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(vi.mocked(sendEmail).mock.calls.map(([to]) => to.trim().toLowerCase()).sort()).toEqual(['other@test.com', 'salon@test.com'])
  })

  it('resolves a segment audience on the server instead of trusting browser-supplied recipients', async () => {
    vi.mocked(getBroadcastRecipients).mockResolvedValue([{ email: 'vip@test.com', firstName: 'V', lastName: 'IP', hasAccount: true }])
    const res = await send({ audience: { segment: 'vip' }, recipients: [{ email: 'attacker@test.com', firstName: '', lastName: '' }], subject: 'Hi', body: 'Text' })
    expect(res.status).toBe(200)
    expect(getBroadcastRecipients).toHaveBeenCalledWith({ segment: 'vip' }, 501)
    expect(sendEmail).toHaveBeenCalledWith('vip@test.com', expect.anything(), expect.anything(), expect.anything())
    expect(sendEmail).not.toHaveBeenCalledWith('attacker@test.com', expect.anything(), expect.anything(), expect.anything())
  })
})

describe('broadcast banner', () => {
  const name = 'broadcast-banner-00000000-0000-4000-8000-000000000001.png'
  const alt = 'Offer & "Summer" <2026>'
  const link = 'https://shop.test/offer?a=1&b=2'
  const payload = (banner: Record<string, unknown>) => ({
    recipients: [THREE[2]], subject: 'An offer', body: 'Hello {first_name} <b>offer</b>', banner,
  })

  it.each([undefined, link])('renders a banner after the body with optional link %s', async (target) => {
    const res = await send(payload({ name, alt, link: target }))
    expect(res.status).toBe(200)
    const [, , html, options] = vi.mocked(sendEmail).mock.calls[0]
    expect(html).toContain('Hello Ok &lt;b&gt;offer&lt;/b&gt;')
    expect(html).toContain(`<img src="https://shop.test/api/media/${name}" alt="Offer &amp; &quot;Summer&quot; &lt;2026&gt;"`)
    expect(html).toContain('max-width:100%;height:auto')
    expect(html.indexOf('<img')).toBeGreaterThan(html.indexOf('Hello Ok'))
    expect(html.indexOf('token=signed')).toBeGreaterThan(html.indexOf('<img'))
    expect(options).toMatchObject({
      listUnsubscribeUrl: expect.stringContaining('token=signed'),
      text: expect.stringContaining('token=signed'),
    })
    expect(options?.text).toContain(alt)
    if (target) {
      expect(html).toContain('<a href="https://shop.test/offer?a=1&amp;b=2"><img')
      expect(options?.text).toContain(target)
    } else {
      expect(html).not.toContain('</a></div>')
      expect(options?.text).not.toContain('/offer')
    }
  })

  it.each(['javascript:alert(1)', 'http://shop.test', '//shop.test', 'https://user@shop.test', 'https://'])(
    'rejects invalid banner link %s before processing the delivery',
    async (link) => {
      const res = await send(payload({ name, alt, link }))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'invalid_banner_link' })
      expect(h.findAsset).not.toHaveBeenCalled()
      expect(sendEmail).not.toHaveBeenCalled()
      expect(h.audits).toHaveLength(0)
    },
  )

  it.each([null, { size: 1024 * 1024 + 1, mimeType: 'image/png' }, { size: 128, mimeType: 'image/jpeg' }])(
    'rejects missing or inadmissible banner assets %j',
    async (asset) => {
      h.findAsset.mockResolvedValueOnce(asset)
      const res = await send(payload({ name, alt }))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'invalid_banner_asset' })
      expect(sendEmail).not.toHaveBeenCalled()
      expect(h.audits).toHaveLength(0)
    },
  )
})

describe('POST /api/admin/broadcast — input', () => {
  const one = [{ email: 'a@test.com', firstName: 'A', lastName: 'One' }]
  it.each([
    ['invalid segment', { audience: { segment: 'everyone' }, subject: 'S', body: 'B' }, 'invalid_segment'],
    ['missing subject', { recipients: one, subject: ' ', body: 'B' }, 'subject_required'],
    ['missing body', { recipients: one, subject: 'S', body: '' }, 'body_required'],
    ['no valid recipients', { recipients: [{ email: 'not-an-email', firstName: '', lastName: '' }], subject: 'S', body: 'B' }, 'no_recipients'],
    ['too many recipients', { recipients: Array.from({ length: 501 }, (_, i) => ({ email: `r${i}@test.com`, firstName: '', lastName: '' })), subject: 'S', body: 'B' }, 'too_many_recipients'],
  ])('rejects %s without auditing or sending', async (_label, payload, error) => {
    const res = await send(payload)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(error)
    expect(h.audits).toHaveLength(0)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('rejects a malformed idempotency key', async () => {
    const res = await request(one, 'bad key')
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_idempotency_key')
    expect(sendEmail).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/broadcast — audit', () => {
  it('audits the preparation before SMTP and the outcome after it, with counts only', async () => {
    vi.mocked(getMarketingOptedOutSet).mockResolvedValue(new Set(['opted@test.com']))
    vi.mocked(sendEmail).mockImplementation(async (to: string) => {
      expect(actions()).toEqual(['broadcast.prepared'])
      if (to === 'fail@test.com') throw new Error('smtp down')
    })

    await request(THREE, 'bcast-key-0001')

    expect(h.audits).toEqual([
      {
        actorId: 'admin', action: 'broadcast.prepared', entityType: 'broadcast', entityId: 'broadcast:admin:bcast-key-0001',
        requestId: 'broadcast:admin:bcast-key-0001',
        after: { channel: 'email', audience: 'manual', segment: null, recipients: 3, optedOut: 1, noConsent: 0 },
      },
      {
        actorId: 'admin', action: 'broadcast.delivery_recorded', entityType: 'broadcast', entityId: 'broadcast:admin:bcast-key-0001',
        requestId: 'broadcast:admin:bcast-key-0001',
        after: { channel: 'email', sent: 1, failed: 1, skipped: 1, optedOut: 1, noConsent: 0 },
      },
    ])
    const serialized = JSON.stringify(h.audits)
    for (const secret of ['@test.com', 'Hello', 'Private message', 'Fail', 'unsubscribe']) expect(serialized).not.toContain(secret)
  })

  it('records the segment name for a server-resolved audience', async () => {
    vi.mocked(getBroadcastRecipients).mockResolvedValue([{ email: 'vip@test.com', firstName: 'V', lastName: 'IP', hasAccount: true }])
    vi.mocked(getBroadcastAudienceCount).mockResolvedValue({ candidates: 2034, noBasis: 2030, optedOut: 3, undeliverable: 0, eligible: 1 })
    await send({ audience: {}, subject: 'Hi', body: 'Text' })
    expect(getBroadcastRecipients).toHaveBeenCalledWith({ segment: undefined }, 501)
    expect(h.audits[0].after).toEqual({
      channel: 'email', audience: 'segment', segment: 'all', list: null,
      candidates: 2034, recipients: 1, optedOut: 3, noConsent: 2030, undeliverable: 0,
    })
  })

  it('sends to a subscriber list selected on the server', async () => {
    vi.mocked(getBroadcastRecipients).mockResolvedValue([{ email: 'guest@test.com', firstName: '', lastName: '', hasAccount: true }])
    vi.mocked(getBroadcastAudienceCount).mockResolvedValue({ candidates: 1, noBasis: 0, optedOut: 0, undeliverable: 0, eligible: 1 })
    const res = await send({ audience: { list: 'subscribers_no_account' }, subject: 'Hi', body: 'Text' })
    expect(res.status).toBe(200)
    expect(getBroadcastRecipients).toHaveBeenCalledWith({ list: 'subscribers_no_account' }, 501)
    expect(sendEmail).toHaveBeenCalledWith('guest@test.com', expect.anything(), expect.anything(), expect.anything())
    expect(h.audits[0].after).toMatchObject({ audience: 'list', segment: null, list: 'subscribers_no_account', recipients: 1 })
  })

  it.each([
    ['unknown list', { list: 'everyone' }],
    ['list and segment together', { list: 'marketing_all', segment: 'vip' }],
    ['not an object', 'everyone'],
    ['an array', []],
    ['picked addresses without a list', { emails: ['a@test.com'] }],
    ['picked addresses with a segment', { segment: 'vip', emails: ['a@test.com'] }],
    ['picked addresses not an array', { list: 'marketing_all', emails: 'a@test.com' }],
    ['a picked address not a string', { list: 'marketing_all', emails: [42] }],
  ])('rejects an invalid audience (%s) before reading recipients', async (_name, audience) => {
    const res = await send({ audience, subject: 'Hi', body: 'Text' })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_audience')
    expect(getBroadcastRecipients).not.toHaveBeenCalled()
  })

  it.each([['empty', ''], ['number', 0], ['boolean', false]])('rejects a %s segment', async (_name, segment) => {
    const res = await send({ audience: { segment }, subject: 'Hi', body: 'Text' })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_segment')
    expect(getBroadcastRecipients).not.toHaveBeenCalled()
  })

  it('sends to addresses picked by hand from a list, selected again by the list rules on the server', async () => {
    vi.mocked(getBroadcastRecipients).mockResolvedValue([
      { email: 'member@test.com', firstName: 'Member', lastName: 'One', hasAccount: true },
      { email: 'guest@test.com', firstName: '', lastName: '', hasAccount: false },
    ])
    const res = await send({ audience: { list: 'marketing_all', emails: [' Member@Test.com ', 'guest@test.com', 'member@test.com', 'gone@test.com'] }, subject: 'Hi', body: 'Text' })
    expect(res.status).toBe(200)
    // Normalized and one per address; the names come from the server, not from the browser.
    expect(getBroadcastRecipients).toHaveBeenCalledWith({ list: 'marketing_all', emails: ['member@test.com', 'guest@test.com', 'gone@test.com'] }, 501)
    expect(getBroadcastAudienceCount).not.toHaveBeenCalled()
    expect(await res.json()).toMatchObject({ sent: 2, notEligible: 1 })
    expect(vi.mocked(sendEmail).mock.calls.map(([to]) => to)).toEqual(['member@test.com', 'guest@test.com'])
    expect(h.audits[0].after).toEqual({
      channel: 'email', audience: 'list', segment: null, list: 'marketing_all', selection: 'manual',
      selected: 3, recipients: 2, notEligible: 1, optedOut: 0, noConsent: 0,
    })
    expect(JSON.stringify(h.audits)).not.toContain('@test.com')
  })

  it('still re-checks consent and opt-out right before sending to picked addresses', async () => {
    vi.mocked(getBroadcastRecipients).mockResolvedValue([
      { email: 'kept@test.com', firstName: '', lastName: '', hasAccount: true },
      { email: 'unsubscribed-meanwhile@test.com', firstName: '', lastName: '', hasAccount: false },
    ])
    vi.mocked(getMarketingOptedOutSet).mockResolvedValue(new Set(['unsubscribed-meanwhile@test.com']))
    const res = await send({ audience: { list: 'marketing_all', emails: ['kept@test.com', 'unsubscribed-meanwhile@test.com'] }, subject: 'Hi', body: 'Text' })
    expect(await res.json()).toMatchObject({ sent: 1, skipped: 1, optedOut: 1, notEligible: 0 })
    expect(vi.mocked(sendEmail).mock.calls.map(([to]) => to)).toEqual(['kept@test.com'])
  })

  it('refuses more than 500 picked addresses without cutting the selection or sending', async () => {
    const emails = Array.from({ length: 501 }, (_, i) => `p${i}@test.com`)
    const res = await send({ audience: { list: 'marketing_all', emails }, subject: 'Hi', body: 'Text' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'too_many_recipients', max: 500, selected: 501 })
    expect(getBroadcastRecipients).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
    expect(h.audits).toHaveLength(0)
  })

  it('refuses an empty selection and one where no picked address is eligible', async () => {
    const empty = await send({ audience: { list: 'marketing_all', emails: [] }, subject: 'Hi', body: 'Text' })
    expect(empty.status).toBe(400)
    expect((await empty.json()).error).toBe('no_recipients')
    vi.mocked(getBroadcastRecipients).mockResolvedValue([])
    const none = await send({ audience: { list: 'marketing_all', emails: ['gone@test.com'] }, subject: 'Hi', body: 'Text' })
    expect(none.status).toBe(400)
    expect(await none.json()).toEqual({ error: 'no_recipients', notEligible: 1 })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(h.audits).toHaveLength(0)
  })

  it('refuses more than 500 eligible recipients of an audience without sending', async () => {
    vi.mocked(getBroadcastRecipients).mockResolvedValue(Array.from({ length: 501 }, (_, i) => ({ email: `s${i}@test.com`, firstName: '', lastName: '', hasAccount: true })))
    vi.mocked(getBroadcastAudienceCount).mockResolvedValue({ candidates: 700, noBasis: 150, optedOut: 0, undeliverable: 0, eligible: 550 })
    const res = await send({ audience: { list: 'marketing_all' }, subject: 'Hi', body: 'Text' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'too_many_recipients', max: 500, eligible: 550 })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(h.audits).toHaveLength(0)
  })

  it('still re-checks consent and opt-out right before sending to a server-selected audience', async () => {
    vi.mocked(getBroadcastRecipients).mockResolvedValue([
      { email: 'kept@test.com', firstName: '', lastName: '', hasAccount: true },
      { email: 'unsubscribed-meanwhile@test.com', firstName: '', lastName: '', hasAccount: true },
      { email: 'withdrew-meanwhile@test.com', firstName: '', lastName: '', hasAccount: true },
    ])
    vi.mocked(getMarketingOptedOutSet).mockResolvedValue(new Set(['unsubscribed-meanwhile@test.com']))
    vi.mocked(getMarketingConsentedSet).mockResolvedValue(new Set(['kept@test.com', 'unsubscribed-meanwhile@test.com']))
    const res = await send({ audience: { list: 'marketing_all' }, subject: 'Hi', body: 'Text' })
    expect(await res.json()).toMatchObject({ sent: 1, skipped: 2, optedOut: 1, noConsent: 1 })
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledWith('kept@test.com', expect.anything(), expect.anything(), expect.anything())
  })

  it('refuses with 503 before claiming the send when NEWSLETTER_UNSUB_SECRET is missing', async () => {
    vi.mocked(marketingUnsubAvailable).mockReturnValue(false)
    const res = await request(THREE, 'broadcast-no-secret')
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe('unsubscribe_unavailable')
    expect(h.audits).toHaveLength(0)
    expect(getMarketingOptedOutSet).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('sends nothing when the audit before SMTP fails', async () => {
    h.appendServerAudit.mockRejectedValueOnce(new Error('audit unavailable'))
    const res = await request(THREE)
    expect(res.status).toBe(500)
    expect((await res.json()).error).toBe('internal_error')
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('a failure to record the outcome keeps the response and never lets a retry resend', async () => {
    h.appendServerAudit
      .mockImplementationOnce(writeAudit)
      .mockRejectedValueOnce(new Error('audit down'))
      .mockRejectedValueOnce(new Error('audit down'))

    const first = await request(THREE, 'bcast-key-0002')
    expect(await first.json()).toMatchObject({ ok: true, sent: 3 })

    const retry = await request(THREE, 'bcast-key-0002')
    expect(retry.status).toBe(409)
    expect((await retry.json()).error).toBe('in_progress')
    expect(sendEmail).toHaveBeenCalledTimes(3)
  })
})

describe('POST /api/admin/broadcast — repeats and concurrency', () => {
  it('replays a technical retry from the recorded counts without sending again', async () => {
    vi.mocked(getMarketingOptedOutSet).mockResolvedValue(new Set(['opted@test.com']))
    await request(THREE, 'bcast-key-0003')
    const retry = await request(THREE, 'bcast-key-0003')
    expect(await retry.json()).toEqual({ ok: true, sent: 2, failed: 0, skipped: 1, optedOut: 1, noConsent: 0, failedEmails: [], replayed: true })
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(h.audits).toHaveLength(2)
  })

  it('a concurrent duplicate with the same key sends each email once', async () => {
    let releaseSmtp = (): void => undefined
    vi.mocked(sendEmail).mockImplementationOnce(() => new Promise<void>((resolve) => { releaseSmtp = resolve }))

    const first = request(THREE, 'bcast-key-0004')
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalledTimes(1))
    const duplicate = await request(THREE, 'bcast-key-0004')
    releaseSmtp()
    await first

    expect(duplicate.status).toBe(409)
    expect(sendEmail).toHaveBeenCalledTimes(3)
    expect(actions().filter((a) => a === 'broadcast.prepared')).toHaveLength(1)
  })

  it('lets the same key try again when nothing was delivered', async () => {
    vi.mocked(sendEmail).mockRejectedValue(new Error('smtp down'))
    await request(THREE, 'bcast-key-0005')
    vi.mocked(sendEmail).mockResolvedValue(undefined)

    const retry = await request(THREE, 'bcast-key-0005')

    expect(await retry.json()).toMatchObject({ ok: true, sent: 3, failed: 0 })
    expect(actions()).toEqual(['broadcast.prepared', 'broadcast.delivery_recorded', 'broadcast.prepared', 'broadcast.delivery_recorded'])
  })

  it('keeps an explicit resend (new action, new key) available', async () => {
    await request(THREE, 'bcast-key-0006')
    await request(THREE, 'bcast-key-0007')
    expect(sendEmail).toHaveBeenCalledTimes(6)
  })
})

describe('POST /api/admin/broadcast — «Рассылки запрещены»', () => {
  it('skips a recipient blocked after the list was read (checked right before SMTP)', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.sendMarketingEmail).mockResolvedValueOnce('suppressed')

    const res = await request([
      { email: 'late@test.com', firstName: 'Late', lastName: 'Block' },
      { email: 'ok@test.com', firstName: 'Ok', lastName: 'Two' },
    ])

    expect(await res.json()).toEqual({ ok: true, sent: 1, failed: 0, skipped: 1, optedOut: 1, noConsent: 0, failedEmails: [] })
    expect(vi.mocked(sendEmail).mock.calls.map(([to]) => to)).toEqual(['ok@test.com'])
  })
})

describe('POST /api/admin/broadcast — marketing consent', () => {
  it('sends only to addresses with marketing consent and counts the rest', async () => {
    vi.mocked(getMarketingConsentedSet).mockResolvedValue(new Set(['ok@test.com']))
    vi.mocked(getMarketingOptedOutSet).mockResolvedValue(new Set(['opted@test.com']))

    const res = await request(THREE)

    expect(await res.json()).toEqual({ ok: true, sent: 1, failed: 0, skipped: 2, optedOut: 1, noConsent: 1, failedEmails: [] })
    expect(vi.mocked(sendEmail).mock.calls.map(([to]) => to)).toEqual(['ok@test.com'])
    expect(h.audits[0].after).toMatchObject({ recipients: 3, optedOut: 1, noConsent: 1 })
  })

  it('asks for the consent to be re-read right before SMTP', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.sendMarketingEmail).mockResolvedValueOnce('no_consent')

    const res = await request([
      { email: 'withdrawn@test.com', firstName: 'W', lastName: 'D' },
      { email: 'ok@test.com', firstName: 'Ok', lastName: 'Two' },
    ])

    expect(await res.json()).toEqual({ ok: true, sent: 1, failed: 0, skipped: 1, optedOut: 0, noConsent: 1, failedEmails: [] })
    expect(vi.mocked(suppression.sendMarketingEmail).mock.calls[0]?.[3]).toEqual({ category: 'broadcast', consent: 'user_or_newsletter' })
  })
})

describe('MailDocument content (stage 3a)', () => {
  const IMAGE = 'broadcast-banner-00000000-0000-4000-8000-000000000001.png'
  const content = {
    version: 1,
    preheader: 'Preview line',
    blocks: [
      { id: 't', type: 'text', content: [
        { type: 'heading', level: 2, children: [{ text: 'Hi {first_name}' }] },
        { type: 'paragraph', children: [{ text: 'See ' }, { text: 'catalog', link: '/lv/catalog', bold: true }] },
      ] },
      { id: 'i', type: 'image', asset: IMAGE, alt: 'Banner', link: 'https://partner.example/x' },
      { id: 'b', type: 'button', label: 'Open {first_name}', link: '/lv/sale', align: 'center' },
    ],
  }
  const withContent = (extra: Record<string, unknown> = {}) => send({ recipients: [THREE[2]], subject: 'Offer for {first_name}', content, ...extra })

  it('renders the document per recipient with the unsubscribe footer and List-Unsubscribe', async () => {
    const res = await withContent()
    expect(res.status).toBe(200)
    expect(h.findAssets).toHaveBeenCalledWith(expect.objectContaining({ where: { name: { in: [IMAGE] } } }))
    const [to, subject, html, options] = vi.mocked(sendEmail).mock.calls[0]
    expect(to).toBe('ok@test.com')
    expect(subject).toBe('Offer for Ok')
    expect(html).toMatch(/<h2 style="[^"]*">Hi Ok<\/h2>/u)
    expect(html).toContain('href="https://shop.test/lv/catalog"')
    expect(html).toContain(`<a href="https://partner.example/x"><img src="https://shop.test/api/media/${IMAGE}"`)
    // Variables only in text and subject, never in button labels or links.
    expect(html).toContain('>Open {first_name}</a>')
    expect(html).toContain('>Отписаться от рекламных писем</a>')
    expect(options).toMatchObject({ listUnsubscribeUrl: expect.stringContaining('token=signed'), text: expect.stringContaining('Hi Ok') })
    expect(options?.text).toContain('Open {first_name}: https://shop.test/lv/sale')
  })

  it('keeps consent and opt-out rules for document letters', async () => {
    vi.mocked(getMarketingOptedOutSet).mockResolvedValue(new Set(['opted@test.com']))
    vi.mocked(getMarketingConsentedSet).mockResolvedValue(new Set(['ok@test.com']))
    const res = await send({ recipients: THREE, subject: 'S', content })
    expect(await res.json()).toMatchObject({ sent: 1, optedOut: 1, noConsent: 1 })
    expect(vi.mocked(sendEmail).mock.calls.map(([address]) => address)).toEqual(['ok@test.com'])
  })

  it.each([
    ['invalid structure', { ...content, blocks: [{ id: 'x', type: 'html', html: '<script>x</script>' }] }, 'invalid_document'],
    ['unsafe link', { ...content, blocks: [{ id: 'b', type: 'button', label: 'Go', link: 'javascript:alert(1)', align: 'left' }] }, 'invalid_document'],
    ['image-only letter', { version: 1, blocks: [{ id: 'i', type: 'image', asset: IMAGE, alt: 'A' }] }, 'body_required'],
  ])('refuses %s without sending or claiming the send', async (_, bad, error) => {
    const res = await send({ recipients: [THREE[2]], subject: 'S', content: bad })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(error)
    expect(sendEmail).not.toHaveBeenCalled()
    expect(h.audits).toHaveLength(0)
  })

  it('reports where the document is wrong', async () => {
    const res = await send({ recipients: [THREE[2]], subject: 'S', content: { ...content, blocks: [content.blocks[0], { id: 'i', type: 'image', asset: IMAGE, alt: '' }] } })
    expect(await res.json()).toMatchObject({ error: 'invalid_document', path: 'blocks.1.alt', reason: 'required' })
  })

  it('refuses old and new fields together', async () => {
    const res = await withContent({ body: 'Old text' })
    expect(await res.json()).toMatchObject({ error: 'invalid_document', reason: 'mixed_fields' })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('accepts only existing mailing images', async () => {
    h.findAssets.mockResolvedValue([])
    const missing = await withContent()
    expect(await missing.json()).toEqual({ error: 'invalid_image_asset' })
    h.findAssets.mockResolvedValue([{ name: IMAGE, size: 2 * 1024 * 1024, mimeType: 'image/png' }])
    expect((await withContent()).status).toBe(400)
    h.findAssets.mockResolvedValue([{ name: IMAGE, size: 10, mimeType: 'image/gif' }])
    expect((await withContent()).status).toBe(400)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('does not send images over http', async () => {
    vi.mocked(getSiteUrl).mockReturnValueOnce('http://shop.test')
    const res = await withContent()
    expect(res.status).toBe(503)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('refuses a document over 64 KB and a subject over 150 characters (also in the old form)', async () => {
    const huge = { version: 1, blocks: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, type: 'text', content: [{ type: 'paragraph', children: [{ text: 'x'.repeat(4000) }] }] })) }
    expect(await (await send({ recipients: [THREE[2]], subject: 'S', content: huge })).json()).toMatchObject({ error: 'document_too_large', max: 65536 })
    expect(await (await send({ recipients: [THREE[2]], subject: 'x'.repeat(151), content })).json()).toEqual({ error: 'subject_too_long', max: 150 })
    expect(await (await send({ recipients: [THREE[2]], subject: 'x'.repeat(151), body: 'Old' })).json()).toEqual({ error: 'subject_too_long', max: 150 })
    expect((await send({ recipients: [THREE[2]], subject: 'x'.repeat(150), body: 'Old' })).status).toBe(200)
  })

  it('refuses an old-form body over the text limits instead of cutting it', async () => {
    const res = await send({ recipients: [THREE[2]], subject: 'S', body: 'x'.repeat(5001) })
    expect(await res.json()).toMatchObject({ error: 'invalid_document', reason: 'too_long' })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('refuses a letter whose final HTML (personalisation included) exceeds 90 KB, before claiming the send', async () => {
    const longName = 'N'.repeat(320)
    const many = { version: 1, blocks: Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, type: 'text', content: [{ type: 'paragraph', children: Array.from({ length: 10 }, () => ({ text: '{first_name}' })) }] })) }
    const res = await send({ recipients: [{ email: 'big@test.com', firstName: longName, lastName: '' }], subject: 'S', content: many })
    expect(await res.json()).toEqual({ error: 'rendered_too_large', max: 92160 })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(h.audits).toHaveLength(0)
  })
})
