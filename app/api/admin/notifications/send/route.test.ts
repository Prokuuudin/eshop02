import { describe, it, expect, vi, beforeEach } from 'vitest'
import { POST } from './route'
import { NextRequest } from 'next/server'

const {
  getServerUserMock,
  sendEmailMock,
  userFindManyMock,
  mediaFindManyMock,
  notificationCreateManyMock,
} = vi.hoisted(() => ({
  getServerUserMock: vi.fn(),
  sendEmailMock: vi.fn(),
  userFindManyMock: vi.fn(),
  mediaFindManyMock: vi.fn(),
  notificationCreateManyMock: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/marketing-suppression', async () => (await import('@/tests/helpers/marketing-suppression-mock')).marketingSuppressionPassthrough())
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission: getServerUserMock }))
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: vi.fn() }))
vi.mock('@/lib/mailer', () => ({ sendCampaignEmailOnce: sendEmailMock }))
const unsub = vi.hoisted(() => ({ available: true }))
vi.mock('@/lib/newsletter-store', () => ({
  marketingUnsubAvailable: vi.fn(() => unsub.available),
  marketingUnsubUrl: vi.fn((email: string) => `https://shop.test/api/newsletter/unsubscribe?email=${encodeURIComponent(email)}&token=signed`),
}))
vi.mock('@/lib/site-url', () => ({ getSiteUrl: vi.fn(() => 'https://shop.test') }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: {
      findMany: userFindManyMock,
      findFirst: async ({ where }: { where: { id: string } }) =>
        (await userFindManyMock.mock.results.at(-1)?.value as { id: string }[] | undefined)?.find(u => u.id === where.id) ?? null,
    },
    mediaAsset: { findMany: mediaFindManyMock },
    userNotification: { createMany: notificationCreateManyMock },
    $transaction: vi.fn((callback: (client: unknown) => unknown) => callback({
      userNotification: { createMany: notificationCreateManyMock },
    })),
  },
}))

vi.mock('@/lib/mailings/campaign', async (original) => {
  const { simulateCampaign } = await import('@/tests/helpers/campaign-route-mock')
  const { prisma } = await import('@/lib/prisma')
  const cards: unknown[] = []
  const tx = {
    ...prisma,
    userNotification: { create: async ({ data }: { data: unknown }) => { cards.push(data); return { id: 'synthetic-card' } } },
  }
  return {
    ...await original<typeof import('@/lib/mailings/campaign')>(), replayCampaign: vi.fn(async () => null),
    executeCampaign: simulateCampaign(tx as never, () => {
      if (cards.length) notificationCreateManyMock({ data: cards.splice(0) })
    }),
  }
})
function makeRequest(body: unknown, key = 'route-test-key'): NextRequest {
  return new NextRequest('http://localhost/api/admin/notifications/send', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
  })
}

describe('POST /api/admin/notifications/send', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sendEmailMock.mockResolvedValue('smtp_accepted')
    unsub.available = true
    userFindManyMock.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve(where.id.in.map((id) => ({ id, email: `${id}@example.com`, notificationChannel: 'app', notificationsSubscribed: true, marketingConsent: true }))))
  })

  it('requires a key for sending but not for dry-run', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    const body = { userIds: ['u1'], title: 'T', message: 'M', channel: 'app' }
    const res = await POST(makeRequest(body, ''))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_idempotency_key' })
    expect(userFindManyMock).not.toHaveBeenCalled()
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect((await POST(makeRequest({ ...body, dryRun: true }, ''))).status).toBe(200)
  })
  it('queries only registered customers and excludes technical addresses', async () => {
    getServerUserMock.mockResolvedValue({ id: 'admin-1', email: 'admin@example.com', platformRole: 'admin' })
    await POST(makeRequest({ userIds: ['u1'], title: 'Hello', message: 'Message', channel: 'app' }))

    expect(userFindManyMock).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: { in: ['u1'] },
        platformRole: 'customer',
        mustChangePassword: false,
        NOT: [
          { email: { endsWith: '@client.local', mode: 'insensitive' } },
          { email: { endsWith: '@deleted.invalid', mode: 'insensitive' } },
        ],
      },
    }))
  })

  it('returns 403 when not authenticated', async () => {
    getServerUserMock.mockResolvedValue(null)
    const res = await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info', channel: 'app' }))
    expect(res.status).toBe(403)
  })

  it('returns 403 when caller is not admin', async () => {
    getServerUserMock.mockResolvedValue({ id: 'u1', platformRole: 'customer' })
    const res = await POST(makeRequest({ userIds: ['u2'], title: 'T', message: 'M', type: 'info', channel: 'app' }))
    expect(res.status).toBe(403)
  })

  it('returns 400 when userIds is empty', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    const res = await POST(makeRequest({ userIds: [], title: 'T', message: 'M', type: 'info', channel: 'app' }))
    expect(res.status).toBe(400)
  })

  it('returns 400 when userIds exceeds the recipient cap', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    const userIds = Array.from({ length: 501 }, (_, i) => `u${i}`)
    const res = await POST(makeRequest({ userIds, title: 'T', message: 'M', type: 'info', channel: 'app' }))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('too_many_recipients')
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
  })

  it('returns 400 when title is missing', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    const res = await POST(makeRequest({ userIds: ['u1'], message: 'M', type: 'info', channel: 'app' }))
    expect(res.status).toBe(400)
  })

  it('returns 400 when message is missing', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    const res = await POST(makeRequest({ userIds: ['u1'], title: 'T', type: 'info', channel: 'app' }))
    expect(res.status).toBe(400)
  })

  it('creates app notifications for customers who selected app delivery', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    notificationCreateManyMock.mockResolvedValue({ count: 2 })
    const res = await POST(makeRequest({
      userIds: ['u1', 'u2'],
      title: 'Flash sale',
      message: 'Use code SAVE10',
      type: 'info',
      channel: 'app',
    }))
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.appDelivered).toBe(2)
    expect(json.emailsSent).toBe(0)
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(notificationCreateManyMock).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ userId: 'u1', title: 'Flash sale', channel: 'app' }),
        expect.objectContaining({ userId: 'u2', title: 'Flash sale', channel: 'app' }),
      ]),
    })
  })

  it('never adds a channel the client did not choose: an admin choice of the account only narrows', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([
      { id: 'u1', email: 'alice@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true },
      { id: 'u2', email: 'bob@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true },
    ])
    notificationCreateManyMock.mockResolvedValue({ count: 2 })
    sendEmailMock.mockResolvedValue('smtp_accepted')
    const res = await POST(makeRequest({
      userIds: ['u1', 'u2'],
      title: 'Sale',
      message: 'Big discounts',
      type: 'success',
      channel: 'app',
    }))
    const json = await res.json()
    expect(res.status).toBe(200)
    // Email-only clients: «account only» neither creates an in-app notification nor sends email.
    expect(json.appDelivered).toBe(0)
    expect(json.emailsSent).toBe(0)
    expect(json.channelNotChosen).toEqual({ app: 0, email: 2 })
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('sends by each client preference when no channel is chosen', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([
      { id: 'u1', email: 'alice@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true },
      { id: 'u2', email: 'bob@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true },
    ])
    sendEmailMock.mockResolvedValue('smtp_accepted')
    const res = await POST(makeRequest({ userIds: ['u1', 'u2'], title: 'Sale', message: 'Big discounts', type: 'success' }))
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.emailsSent).toBe(2)
    expect(json.emailsFailed).toBe(0)
    expect(sendEmailMock).toHaveBeenCalledTimes(2)
  })

  it('narrows a client with both channels to the channel the admin chose', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([
      { id: 'u1', email: 'alice@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true },
    ])
    notificationCreateManyMock.mockResolvedValue({ count: 1 })
    sendEmailMock.mockResolvedValue('smtp_accepted')
    const emailOnly = await (await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info', channel: 'email' }))).json()
    expect(emailOnly).toMatchObject({ appDelivered: 0, emailsSent: 1, channel: 'email', channelNotChosen: { app: 1, email: 0 } })
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    vi.clearAllMocks()
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([
      { id: 'u1', email: 'alice@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true },
    ])
    notificationCreateManyMock.mockResolvedValue({ count: 1 })
    const appOnly = await (await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info', channel: 'app' }))).json()
    expect(appOnly).toMatchObject({ appDelivered: 1, emailsSent: 0, channel: 'app', channelNotChosen: { app: 0, email: 1 } })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('rejects an unknown channel choice before planning', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    const res = await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info', channel: 'sms' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_channel')
    expect(userFindManyMock).not.toHaveBeenCalled()
  })

  it('counts failed emails separately, still returns 200', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'bad@bad.bad', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true }])
    notificationCreateManyMock.mockResolvedValue({ count: 1 })
    sendEmailMock.mockRejectedValue(new Error('smtp error'))
    const res = await POST(makeRequest({
      userIds: ['u1'],
      title: 'T',
      message: 'M',
      type: 'info',
      channel: 'email',
    }))
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.emailsSent).toBe(0)
    expect(json.emailsFailed).toBe(1)
    expect(json.selected).toBe(1)
  })

  it('rejects javascript: links', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    notificationCreateManyMock.mockResolvedValue({ count: 1 })
    const res = await POST(makeRequest({
      userIds: ['u1'],
      title: 'T',
      message: 'M',
      type: 'info',
      channel: 'app',
      link: 'javascript:alert(1)',
    }))
    expect(res.status).toBe(400)
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
  })

  it('uses both delivery paths when the customer selected both', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([
      { id: 'u1', email: 'alice@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true },
    ])
    notificationCreateManyMock.mockResolvedValue({ count: 1 })
    sendEmailMock.mockResolvedValue('smtp_accepted')
    const res = await POST(makeRequest({
      userIds: ['u1'],
      title: 'T',
      message: 'M',
      type: 'info',
    }))
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.appDelivered).toBe(1)
    expect(json.emailsSent).toBe(1)
    expect(sendEmailMock).toHaveBeenCalledTimes(1)
    expect(notificationCreateManyMock).toHaveBeenCalledWith({
      data: expect.arrayContaining([expect.objectContaining({ userId: 'u1', channel: 'both' })]),
    })
  })

  it('filters empty strings from userIds', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    notificationCreateManyMock.mockResolvedValue({ count: 2 })
    const res = await POST(makeRequest({
      userIds: ['u1', '', 'u2'],
      title: 'T',
      message: 'M',
      type: 'info',
      channel: 'app',
    }))
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.appDelivered).toBe(2)
    expect(notificationCreateManyMock).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ userId: 'u1' }),
        expect.objectContaining({ userId: 'u2' }),
      ]),
    })
  })

  it('honours unsubscribe on the server', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'both', notificationsSubscribed: false, marketingConsent: true }])
    const res = await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info', channel: 'both' }))
    expect(await res.json()).toMatchObject({ appDelivered: 0, emailsSent: 0, appExcluded: { notifications_off: 1 }, emailExcluded: { notifications_off: 1 } })
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('does not deliver promo without marketing consent', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: false }])
    const res = await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'promo', channel: 'both' }))
    expect(await res.json()).toMatchObject({ appDelivered: 0, emailsSent: 0, appExcluded: { no_consent: 1 }, emailExcluded: { no_consent: 1 } })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it.each(['https://evil.test', '//evil.test', 'javascript:alert(1)'])('rejects unsafe link %s', async (link) => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    expect((await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info', channel: 'app', link }))).status).toBe(400)
  })

  it('rejects title and message above their limits', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    expect((await POST(makeRequest({ userIds: ['u1'], title: 'x'.repeat(151), message: 'M' }))).status).toBe(400)
    expect((await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'x'.repeat(5001) }))).status).toBe(400)
  })

  it('adds verified images and PDFs as regular attachments', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true }])
    mediaFindManyMock.mockResolvedValue([
      { name: 'greeting.png', mimeType: 'image/png', size: 8, data: new Uint8Array([1]) },
      { name: 'offer.pdf', mimeType: 'application/pdf', size: 10, data: new Uint8Array([2]) },
    ])
    sendEmailMock.mockResolvedValue('smtp_accepted')
    const attachments = [
      { path: '/api/media/greeting.png', name: 'Greeting.png' },
      { path: '/api/media/offer.pdf', name: 'Offer.pdf' },
    ]
    const response = await POST(makeRequest({ userIds: ['u1'], title: 'Happy New Year', message: 'Best wishes', attachments }))
    expect(response.status).toBe(200)
    expect(notificationCreateManyMock).toHaveBeenCalledWith({ data: expect.arrayContaining([expect.objectContaining({ attachments })]) })
    expect(sendEmailMock).toHaveBeenCalledWith(expect.any(String), 'Happy New Year', expect.any(String), expect.objectContaining({ attachments: [
      expect.objectContaining({ filename: 'Greeting.png', contentType: 'image/png' }),
      expect.objectContaining({ filename: 'Offer.pdf', contentType: 'application/pdf' }),
    ], text: 'Happy New Year\n\nBest wishes' }))
  })

  it('does not call SMTP when the protected attachment cannot be read at send time', async () => {
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true }])
    mediaFindManyMock
      .mockResolvedValueOnce([{ name: 'offer.pdf', mimeType: 'application/pdf', size: 10, data: new Uint8Array([2]) }])
      .mockRejectedValueOnce(new Error('synthetic read failure'))
    const attachments = [{ path: '/api/media/offer.pdf', name: 'Offer.pdf' }]
    const response = await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', attachments }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ emailsSent: 0, emailsFailed: 1, emailsUnknown: 0 })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/notifications/send — «Рассылки запрещены»', () => {
  beforeEach(() => vi.clearAllMocks())

  it('drops only the email channel for a blocked client and reports the count; the in-app notification is kept', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.suppressedUserIds).mockResolvedValueOnce(['u1'])
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    notificationCreateManyMock.mockResolvedValue({ count: 2 })
    userFindManyMock.mockResolvedValue([
      { id: 'u1', email: 'blocked@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true },
      { id: 'u2', email: 'ok@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true },
    ])

    const res = await POST(makeRequest({ userIds: ['u1', 'u2'], title: 'T', message: 'M', type: 'info' }))

    expect(await res.json()).toMatchObject({ appDelivered: 2, emailsSent: 1, emailExcluded: { opted_out: 1 } })
    expect(sendEmailMock.mock.calls.map(([to]) => to)).toEqual(['ok@example.com'])
  })

  it('counts a block found at send time as suppressed, not as sent or failed', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.marketingEmailExclusion).mockResolvedValueOnce('suppressed')
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'late@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true }])

    const res = await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info' }))

    expect(await res.json()).toMatchObject({ emailsSent: 0, emailsFailed: 0, emailsStoppedAtSend: { opted_out: 1, no_consent: 0 } })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('counts an opt-out found by the per-recipient recheck as stopped at send', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.suppressedUserIds).mockResolvedValueOnce([]).mockResolvedValueOnce(['u1'])
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'late@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true }])

    const res = await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info' }))

    expect(await res.json()).toMatchObject({ emailsSent: 0, emailsFailed: 0, emailExcluded: { opted_out: 0 }, emailsStoppedAtSend: { opted_out: 1, no_consent: 0 } })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/notifications/send — promo: marketing email separate from notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sendEmailMock.mockResolvedValue('smtp_accepted')
    unsub.available = true
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    sendEmailMock.mockResolvedValue('smtp_accepted')
    notificationCreateManyMock.mockResolvedValue({ count: 1 })
  })

  const promo = (extra: Record<string, unknown> = {}) => makeRequest({ userIds: ['u1'], title: 'Sale', message: 'Offer', type: 'promo', ...extra })

  it('emails a consenting client whose internal notifications are off, without an in-app notification', async () => {
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'app', notificationsSubscribed: false, marketingConsent: true }])
    const json = await (await POST(promo())).json()
    expect(json).toMatchObject({ appDelivered: 0, emailsPlanned: 1, emailsSent: 1, appExcluded: { notifications_off: 1 } })
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    const [to, , html, options] = sendEmailMock.mock.calls[0]!
    expect(to).toBe('u1@example.com')
    expect(html).toContain('token=signed')
    expect(options).toMatchObject({ listUnsubscribeUrl: expect.stringContaining('token=signed') })
  })

  it('re-reads consent right before SMTP and counts a withdrawal during the send', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.marketingEmailExclusion).mockResolvedValueOnce('no_consent')
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: true }])
    const json = await (await POST(promo())).json()
    expect(vi.mocked(suppression.marketingEmailExclusion).mock.calls[0]?.[1]).toEqual({ category: 'admin_notification', userId: 'u1', consent: 'user_or_newsletter' })
    expect(json).toMatchObject({ emailsSent: 0, emailsStoppedAtSend: { no_consent: 1, opted_out: 0 } })
  })

  it('gives the in-app promo only with consent and notifications on, and email to app-only clients too', async () => {
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'app', notificationsSubscribed: true, marketingConsent: true }])
    const json = await (await POST(promo())).json()
    expect(json).toMatchObject({ appDelivered: 1, emailsSent: 1 })
  })

  it('an opt-out overrides consent: no promo email and no in-app promo', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.suppressedUserIds).mockResolvedValueOnce(['u1'])
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true }])
    const json = await (await POST(promo())).json()
    expect(json).toMatchObject({ appDelivered: 0, emailsSent: 0, emailExcluded: { opted_out: 1 }, appExcluded: { opted_out: 1 } })
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('emails a client whose basis is a confirmed newsletter sign-up, but gives no in-app promo', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.newsletterSubscriberUserIds).mockResolvedValueOnce(['u1']).mockResolvedValueOnce(['u1'])
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: false }])
    const json = await (await POST(promo())).json()
    expect(vi.mocked(suppression.newsletterSubscriberUserIds).mock.calls[0]?.[1]).toEqual(['u1'])
    expect(json).toMatchObject({ appDelivered: 0, emailsPlanned: 1, emailsSent: 1, appExcluded: { no_consent: 1 } })
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    // The basis is re-read right before SMTP by the same rule as broadcasts.
    expect(vi.mocked(suppression.marketingEmailExclusion).mock.calls[0]?.[1]).toEqual({ category: 'admin_notification', userId: 'u1', consent: 'user_or_newsletter' })
  })

  it('an opt-out overrides a newsletter sign-up: no promo email', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.newsletterSubscriberUserIds).mockResolvedValueOnce(['u1'])
    vi.mocked(suppression.suppressedUserIds).mockResolvedValueOnce(['u1'])
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'email', notificationsSubscribed: true, marketingConsent: false }])
    const json = await (await POST(promo())).json()
    expect(json).toMatchObject({ emailsSent: 0, emailExcluded: { opted_out: 1 } })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('a newsletter sign-up does not change non-promo types', async () => {
    const suppression = await import('@/lib/marketing-suppression')
    vi.mocked(suppression.newsletterSubscriberUserIds).mockResolvedValueOnce(['u1'])
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'app', notificationsSubscribed: false, marketingConsent: false }])
    const json = await (await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info' }))).json()
    expect(json).toMatchObject({ appDelivered: 0, emailsSent: 0, emailExcluded: { notifications_off: 1 } })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('refuses with 503 before creating anything when the unsubscribe link cannot be signed', async () => {
    unsub.available = false
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true }])
    const res = await POST(promo())
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe('unsubscribe_unavailable')
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('keeps non-promo types on the notification settings: consent alone sends nothing', async () => {
    userFindManyMock.mockResolvedValue([{ id: 'u1', email: 'u1@example.com', notificationChannel: 'app', notificationsSubscribed: false, marketingConsent: true }])
    const json = await (await POST(makeRequest({ userIds: ['u1'], title: 'T', message: 'M', type: 'info' }))).json()
    expect(json).toMatchObject({ appDelivered: 0, emailsSent: 0 })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('dry run returns the exact plan without creating, sending or auditing', async () => {
    const audit = await import('@/lib/server-audit')
    userFindManyMock.mockResolvedValue([
      { id: 'u1', email: 'u1@example.com', notificationChannel: 'app', notificationsSubscribed: false, marketingConsent: true },
      { id: 'u2', email: 'u2@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: false },
    ])
    const res = await POST(makeRequest({ userIds: ['u1', 'u2', 'gone'], type: 'promo', dryRun: true }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      dryRun: true, selected: 3, ineligibleSkipped: 1, email: 1, app: 0, none: 1,
      emailExcluded: { no_consent: 1 }, appExcluded: { no_consent: 1, notifications_off: 1 },
      unreachableIds: ['u2', 'gone'], unsubscribeAvailable: true,
    })
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    expect(sendEmailMock).not.toHaveBeenCalled()
    expect(audit.appendServerAudit).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/notifications/send — separate email and account views (stage 3a)', () => {
  const IMAGE = 'broadcast-banner-00000000-0000-4000-8000-000000000001.png'
  const content = {
    version: 1,
    blocks: [
      { id: 't', type: 'text', content: [{ type: 'heading', level: 2, children: [{ text: 'Spring offer' }] }, { type: 'paragraph', children: [{ text: 'Rich text ' }, { text: 'here', italic: true }] }] },
      { id: 'i', type: 'image', asset: IMAGE, alt: 'Banner' },
      { id: 'b', type: 'button', label: 'Shop', link: '/lv/sale', align: 'left' },
    ],
  }
  const both = { id: 'u1', email: 'u1@example.com', notificationChannel: 'both', notificationsSubscribed: true, marketingConsent: true }

  beforeEach(() => {
    vi.clearAllMocks()
    sendEmailMock.mockResolvedValue('smtp_accepted')
    unsub.available = true
    getServerUserMock.mockResolvedValue({ id: 'a1', platformRole: 'admin' })
    sendEmailMock.mockResolvedValue('smtp_accepted')
    notificationCreateManyMock.mockResolvedValue({ count: 1 })
    userFindManyMock.mockResolvedValue([both])
    mediaFindManyMock.mockImplementation(async ({ where }: { where: { name: { in: string[] } } }) =>
      where.name.in.map((name) => ({ name, size: 128, mimeType: 'image/png', data: new Uint8Array([1]) })))
  })

  it('sends the document by email and stores the account card from `app`', async () => {
    const res = await POST(makeRequest({
      userIds: ['u1'], type: 'info', channel: 'both',
      email: { subject: 'Email subject', content },
      app: { title: 'Card title', message: 'Short card text', link: '/lv/sale', image: IMAGE },
    }))
    expect(res.status).toBe(200)
    expect(notificationCreateManyMock).toHaveBeenCalledWith({ data: [expect.objectContaining({ title: 'Card title', message: 'Short card text', link: '/lv/sale', imageUrl: `/api/media/${IMAGE}` })] })
    const [to, subject, html, options] = sendEmailMock.mock.calls[0]!
    expect(to).toBe('u1@example.com')
    expect(subject).toBe('Email subject')
    expect(html).toMatch(/<h2 style="[^"]*">Spring offer<\/h2>/u)
    expect(html).toContain(`<img src="https://shop.test/api/media/${IMAGE}"`)
    expect(html).not.toContain('Short card text')
    expect(html).not.toContain('Unsubscribe')
    expect(options.text).toContain('Shop: ')
  })

  it('promo document letters keep consent, the unsubscribe footer and List-Unsubscribe', async () => {
    await POST(makeRequest({ userIds: ['u1'], type: 'promo', channel: 'email', title: 'Sale', email: { content } }))
    const suppression = await import('@/lib/marketing-suppression')
    expect(vi.mocked(suppression.marketingEmailExclusion)).toHaveBeenCalledWith('u1@example.com',
      expect.objectContaining({ consent: 'user_or_newsletter' }))
    expect(sendEmailMock).toHaveBeenCalledWith('u1@example.com', 'Sale', expect.stringContaining('>Отписаться от рекламных писем</a>'),
      expect.objectContaining({ listUnsubscribeUrl: expect.stringContaining('token=signed') }))
    expect(sendEmailMock.mock.calls[0]![2]).toContain('border-top:4px solid #7c3aed')
  })

  it('does not require the account text for an email-only document, but does when a card is created', async () => {
    expect((await POST(makeRequest({ userIds: ['u1'], type: 'info', channel: 'email', title: 'T', email: { content } }))).status).toBe(200)
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    const res = await POST(makeRequest({ userIds: ['u1'], type: 'info', channel: 'both', title: 'T', email: { content } }))
    expect(await res.json()).toMatchObject({ error: 'message_required' })
  })

  it.each([
    ['an invalid document', { email: { content: { version: 1, blocks: [{ id: 'x', type: 'html' }] } } }, 'invalid_document'],
    ['a subject over 150 characters', { email: { subject: 'x'.repeat(151), content } }, 'subject_too_long'],
    ['an app image that is not a mailing image', { app: { title: 'T', message: 'M', image: 'logo.png' } }, 'invalid_app_image'],
    ['a non-object email field', { email: 'html' }, 'invalid_email'],
  ])('refuses %s before creating or sending anything', async (_, extra, error) => {
    const res = await POST(makeRequest({ userIds: ['u1'], type: 'info', title: 'T', message: 'M', ...extra }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(error)
    expect(notificationCreateManyMock).not.toHaveBeenCalled()
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('refuses images that do not exist as mailing images', async () => {
    mediaFindManyMock.mockResolvedValue([])
    const res = await POST(makeRequest({ userIds: ['u1'], type: 'info', title: 'T', message: 'M', email: { content } }))
    expect(await res.json()).toEqual({ error: 'invalid_image_asset' })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('personalises the document letter per account (subject and text), escaping the values', async () => {
    userFindManyMock.mockResolvedValue([
      { ...both, id: 'u1', email: 'anna@example.com', name: '  Anna   Maria <b>Ozola</b> ' },
      { ...both, id: 'u2', email: 'noname@example.com', name: null },
    ])
    const personal = { version: 1, blocks: [{ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'Hi {first_name} {last_name}, {email}' }] }] }] }
    const res = await POST(makeRequest({ userIds: ['u1', 'u2'], type: 'promo', channel: 'email', title: 'Offer', email: { subject: 'For {first_name}', content: personal } }))
    expect(res.status).toBe(200)
    const calls = sendEmailMock.mock.calls
    const anna = calls.find((call) => call[0] === 'anna@example.com')!
    expect(anna[1]).toBe('For Anna')
    expect(anna[2]).toContain('Hi Anna Maria &lt;b&gt;Ozola&lt;/b&gt;, anna@example.com')
    expect(anna[3].text).toContain('Hi Anna Maria <b>Ozola</b>, anna@example.com')
    const noName = calls.find((call) => call[0] === 'noname@example.com')!
    expect(noName[1]).toBe('For ')
    expect(noName[2]).toContain('Hi  , noname@example.com')
  })

  it('does not personalise the old form (sent as written, as before)', async () => {
    userFindManyMock.mockResolvedValue([{ ...both, name: 'Anna Ozola' }])
    await POST(makeRequest({ userIds: ['u1'], type: 'info', channel: 'email', title: 'Hi {first_name}', message: 'Text {email}' }))
    const [, subject, html] = sendEmailMock.mock.calls[0]!
    expect(subject).toBe('Hi {first_name}')
    expect(html).toContain('Text {email}')
  })

  it('dry run counts letters per address: accounts sharing an address get one email', async () => {
    userFindManyMock.mockResolvedValue([
      { ...both, id: 'u1', email: 'Shared@Example.com' },
      { ...both, id: 'u2', email: 'shared@example.com' },
      { ...both, id: 'u3', email: 'own@example.com' },
    ])
    const res = await POST(makeRequest({ userIds: ['u1', 'u2', 'u3'], type: 'info', channel: 'both', dryRun: true }))
    expect(await res.json()).toMatchObject({ email: 3, emailAddresses: 2, app: 3 })
  })

  it('keeps the old form: title, message and internal link become heading, text and an open button', async () => {
    const previous = process.env.NEXT_PUBLIC_SITE_URL
    process.env.NEXT_PUBLIC_SITE_URL = 'https://shop.test'
    try {
      await POST(makeRequest({ userIds: ['u1'], type: 'info', channel: 'email', title: 'Order', message: 'Shipped', link: '/lv/account/orders' }))
    } finally {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_SITE_URL
      else process.env.NEXT_PUBLIC_SITE_URL = previous
    }
    const [, subject, html, options] = sendEmailMock.mock.calls[0]!
    expect(subject).toBe('Order')
    expect(html).toMatch(/<a href="https:\/\/shop\.test\/lv\/account\/orders" style="[^"]*">Открыть \/ Open \/ Atvērt<\/a>/u)
    expect(options.text).toBe('Order\n\nShipped\n\nОткрыть / Open / Atvērt: https://shop.test/lv/account/orders')
  })
})
