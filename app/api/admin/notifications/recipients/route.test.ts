import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const permissionMock = vi.hoisted(() => vi.fn())
const findManyMock = vi.hoisted(() => vi.fn())
const countMock = vi.hoisted(() => vi.fn())
const suppressedMock = vi.hoisted(() => vi.fn())
const subscribedMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/marketing-suppression', () => ({ suppressedUserIds: suppressedMock, newsletterSubscriberUserIds: subscribedMock }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission: permissionMock }))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findMany: findManyMock, count: countMock } } }))
import { GET } from './route'

describe('GET /api/admin/notifications/recipients', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    permissionMock.mockResolvedValue({ id: 'admin', platformRole: 'admin' })
    findManyMock.mockResolvedValue([{ id: 'customer-150', email: 'found@example.com', name: 'Found', phone: null, cardNumber: null, notificationChannel: 'email', notificationsSubscribed: true }])
    countMock.mockResolvedValue(151)
    suppressedMock.mockResolvedValue([])
    subscribedMock.mockResolvedValue([])
  })

  it('searches only registered customers and excludes technical addresses', async () => {
    const response = await GET(new NextRequest('http://localhost/api/admin/notifications/recipients?search=found&skip=100&take=50'))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ total: 151, skip: 100, take: 50 })
    expect(findManyMock).toHaveBeenCalledWith(expect.objectContaining({
      skip: 100, take: 50,
      where: expect.objectContaining({
        platformRole: 'customer',
        mustChangePassword: false,
        NOT: [
          { email: { endsWith: '@client.local', mode: 'insensitive' } },
          { email: { endsWith: '@deleted.invalid', mode: 'insensitive' } },
        ],
        OR: expect.any(Array),
      }),
    }))
    expect(findManyMock.mock.calls[0]?.[0]?.select).toMatchObject({ notificationChannel: true, notificationsSubscribed: true })
    expect(findManyMock.mock.calls[0]?.[0]?.where).not.toHaveProperty('notificationsSubscribed')
  })

  it.each([
    ['email', { notificationsSubscribed: true, notificationChannel: 'email' }],
    ['app', { notificationsSubscribed: true, notificationChannel: 'app' }],
    ['both', { notificationsSubscribed: true, notificationChannel: 'both' }],
    ['disabled', { notificationsSubscribed: false }],
  ])('filters recipients by %s delivery preference', async (delivery, expected) => {
    const response = await GET(new NextRequest(`http://localhost/api/admin/notifications/recipients?delivery=${delivery}`))
    expect(response.status).toBe(200)
    expect(findManyMock.mock.calls[0]?.[0]?.where).toMatchObject(expected)
  })

  it('marks each listed client with marketing consent and opt-out', async () => {
    findManyMock.mockResolvedValue([
      { id: 'c1', email: 'a@example.com', name: null, phone: null, cardNumber: null, notificationChannel: 'app', notificationsSubscribed: false, marketingConsent: true },
      { id: 'c2', email: 'b@example.com', name: null, phone: null, cardNumber: null, notificationChannel: 'app', notificationsSubscribed: false, marketingConsent: true },
    ])
    suppressedMock.mockResolvedValue(['c2'])
    const response = await GET(new NextRequest('http://localhost/api/admin/notifications/recipients'))
    const json = await response.json()
    expect(json.users.map((u: { id: string; marketingConsent: boolean; marketingSuppressed: boolean }) => [u.id, u.marketingConsent, u.marketingSuppressed]))
      .toEqual([['c1', true, false], ['c2', true, true]])
    expect(findManyMock.mock.calls[0]?.[0]?.select).toMatchObject({ marketingConsent: true })
  })

  it('marks each listed client with a confirmed newsletter sign-up', async () => {
    findManyMock.mockResolvedValue([
      { id: 'c1', email: 'a@example.com', name: null, phone: null, cardNumber: null, notificationChannel: 'app', notificationsSubscribed: false, marketingConsent: false },
      { id: 'c2', email: 'b@example.com', name: null, phone: null, cardNumber: null, notificationChannel: 'app', notificationsSubscribed: false, marketingConsent: false },
    ])
    subscribedMock.mockResolvedValue(['c1'])
    const json = await (await GET(new NextRequest('http://localhost/api/admin/notifications/recipients'))).json()
    expect(json.users.map((u: { id: string; newsletterSubscribed: boolean }) => [u.id, u.newsletterSubscribed])).toEqual([['c1', true], ['c2', false]])
    expect(subscribedMock).toHaveBeenCalledWith(expect.anything(), ['c1', 'c2'])
  })

  it('promo_email filter: consent or a confirmed newsletter sign-up, no opt-out, independent of notification settings', async () => {
    suppressedMock.mockResolvedValueOnce(['blocked-1'])
    subscribedMock.mockResolvedValueOnce(['sub-1'])
    const response = await GET(new NextRequest('http://localhost/api/admin/notifications/recipients?delivery=promo_email&search=x'))
    expect(response.status).toBe(200)
    const where = findManyMock.mock.calls[0]?.[0]?.where
    expect(where).toMatchObject({
      AND: [{ OR: [{ marketingConsent: true }, { id: { in: ['sub-1'] } }] }],
      id: { notIn: ['blocked-1'] },
      // The search keeps its own OR next to the basis.
      OR: expect.any(Array),
    })
    expect(where).not.toHaveProperty('marketingConsent')
    expect(where).not.toHaveProperty('notificationsSubscribed')
    expect(countMock.mock.calls[0]?.[0]?.where).toEqual(where)
  })

  it('promo_app filter: the account\'s own consent (a newsletter sign-up does not count), no opt-out and in-app notifications on', async () => {
    suppressedMock.mockResolvedValueOnce(['blocked-1'])
    await GET(new NextRequest('http://localhost/api/admin/notifications/recipients?delivery=promo_app'))
    expect(findManyMock.mock.calls[0]?.[0]?.where).toMatchObject({ marketingConsent: true, notificationsSubscribed: true, notificationChannel: { in: ['app', 'both'] }, id: { notIn: ['blocked-1'] } })
    expect(subscribedMock).not.toHaveBeenCalledWith(expect.anything())
  })

  it('rejects an unknown delivery filter', async () => {
    const response = await GET(new NextRequest('http://localhost/api/admin/notifications/recipients?delivery=sms'))
    expect(response.status).toBe(400)
    expect(findManyMock).not.toHaveBeenCalled()
  })
})
