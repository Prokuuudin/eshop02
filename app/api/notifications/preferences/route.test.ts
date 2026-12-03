import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const getServerUserMock = vi.hoisted(() => vi.fn())
const findUniqueMock = vi.hoisted(() => vi.fn())
const updateMock = vi.hoisted(() => vi.fn())

const store = vi.hoisted(() => ({
  state: { consent: false, optOut: null as null | 'admin' | 'self_service' | 'erasure' },
  grant: vi.fn(),
  withdraw: vi.fn(),
  txUserFindUnique: vi.fn(),
}))

vi.mock('@/lib/server-auth', () => ({ getServerUser: getServerUserMock }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: findUniqueMock, update: updateMock },
    $transaction: async (run: (tx: unknown) => unknown) => run({ user: { findUnique: store.txUserFindUnique } }),
  },
}))
vi.mock('@/lib/newsletter-store', () => ({
  clientCanLiftSuppression: (source: string) => source === 'self_service',
  getMarketingConsentState: vi.fn(async () => store.state),
  grantMarketingConsent: store.grant,
  withdrawMarketingConsent: store.withdraw,
}))

import { GET, PATCH } from './route'

describe('/api/notifications/preferences', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerUserMock.mockResolvedValue({ id: 'u1', email: 'u1@example.com' })
    store.state = { consent: false, optOut: null }
    store.txUserFindUnique.mockResolvedValue({ id: 'u1', email: 'u1@example.com' })
  })

  it('reads the server-side channel', async () => {
    findUniqueMock.mockResolvedValue({ notificationChannel: 'both', notificationsSubscribed: true })
    const response = await GET()
    expect(await response.json()).toEqual({ channel: 'both', subscribed: true, marketingConsent: false, marketingBlocked: false })
  })

  it('defaults an invalid legacy value to app', async () => {
    findUniqueMock.mockResolvedValue({ notificationChannel: 'legacy' })
    const response = await GET()
    expect(await response.json()).toEqual({ channel: 'app', subscribed: false, marketingConsent: false, marketingBlocked: false })
  })

  it('persists a valid channel for the authenticated user', async () => {
    updateMock.mockResolvedValue({ notificationChannel: 'email', notificationsSubscribed: false })
    const request = new NextRequest('http://localhost/api/notifications/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'email' }),
    })
    const response = await PATCH(request)

    expect(response.status).toBe(200)
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'u1' }, data: { notificationChannel: 'email' },
      select: { notificationChannel: true, notificationsSubscribed: true },
    })
  })

  it('persists subscription independently of the channel', async () => {
    updateMock.mockResolvedValue({ notificationChannel: 'app', notificationsSubscribed: true })
    const response = await PATCH(new NextRequest('http://localhost/api/notifications/preferences', {
      method: 'PATCH', body: JSON.stringify({ subscribed: true }),
    }))
    expect(response.status).toBe(200)
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ data: { notificationsSubscribed: true } }))
  })

  it('rejects an invalid channel', async () => {
    const request = new NextRequest('http://localhost/api/notifications/preferences', {
      method: 'PATCH', body: JSON.stringify({ channel: 'sms' }),
    })
    const response = await PATCH(request)
    expect(response.status).toBe(400)
    expect(updateMock).not.toHaveBeenCalled()
  })

  const patch = (body: unknown) => PATCH(new NextRequest('http://localhost/api/notifications/preferences', { method: 'PATCH', body: JSON.stringify(body) }))

  it('grants marketing consent without touching the notification settings', async () => {
    findUniqueMock.mockResolvedValue({ notificationChannel: 'app', notificationsSubscribed: false })
    store.grant.mockImplementation(async () => { store.state = { consent: true, optOut: null } })
    const response = await patch({ marketingConsent: true })
    expect(response.status).toBe(200)
    expect(store.grant).toHaveBeenCalledWith(expect.anything(), { id: 'u1', email: 'u1@example.com' }, expect.objectContaining({ source: 'account' }))
    expect(updateMock).not.toHaveBeenCalled()
    expect(await response.json()).toEqual({ channel: 'app', subscribed: false, marketingConsent: true, marketingBlocked: false })
  })

  it('withdraws marketing consent', async () => {
    findUniqueMock.mockResolvedValue({ notificationChannel: 'both', notificationsSubscribed: true })
    const response = await patch({ marketingConsent: false })
    expect(response.status).toBe(200)
    expect(store.withdraw).toHaveBeenCalledWith(expect.anything(), { id: 'u1', email: 'u1@example.com' }, expect.objectContaining({ source: 'account' }))
    expect(store.grant).not.toHaveBeenCalled()
  })

  it.each(['admin', 'erasure'] as const)('a %s block cannot be lifted by the client', async (source) => {
    store.state = { consent: false, optOut: source }
    const response = await patch({ marketingConsent: true })
    expect(response.status).toBe(409)
    expect((await response.json()).error).toBe('marketing_blocked')
    expect(store.grant).not.toHaveBeenCalled()
  })

  it('the client may give consent again after their own unsubscribe', async () => {
    store.state = { consent: false, optOut: 'self_service' }
    findUniqueMock.mockResolvedValue({ notificationChannel: 'app', notificationsSubscribed: false })
    expect((await patch({ marketingConsent: true })).status).toBe(200)
    expect(store.grant).toHaveBeenCalled()
  })

  it('reports an admin block in GET without exposing its source', async () => {
    store.state = { consent: false, optOut: 'admin' }
    findUniqueMock.mockResolvedValue({ notificationChannel: 'app', notificationsSubscribed: false })
    expect(await (await GET()).json()).toEqual({ channel: 'app', subscribed: false, marketingConsent: false, marketingBlocked: true })
  })

  it('rejects a non-boolean marketing consent', async () => {
    expect((await patch({ marketingConsent: 'yes' })).status).toBe(400)
    expect(store.grant).not.toHaveBeenCalled()
  })

  it('requires authentication', async () => {
    getServerUserMock.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })
})
