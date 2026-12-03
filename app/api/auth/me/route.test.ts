import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/server-auth', () => ({ getServerUser: vi.fn() }))
vi.mock('@/lib/marketing-offer', () => ({ getMarketingOfferKind: vi.fn() }))

import { getServerUser } from '@/lib/server-auth'
import { getMarketingOfferKind } from '@/lib/marketing-offer'
import { GET } from './route'

describe('GET /api/auth/me', () => {
  beforeEach(() => vi.clearAllMocks())

  it('allows a session that still requires a password change to be identified', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', mustChangePassword: true } as never)
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ user: { id: 'u1' } })
    expect(getServerUser).toHaveBeenCalledWith({ allowPasswordChangeRequired: true })
  })

  it('reports which subscribe prompt is due with the session check', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', platformRole: 'customer', mustChangePassword: false } as never)
    vi.mocked(getMarketingOfferKind).mockResolvedValue('modal')
    const response = await GET()
    expect(await response.json()).toMatchObject({ user: { id: 'u1' }, marketingOffer: 'modal' })
  })

  it('a failing prompt lookup never affects the session answer', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', platformRole: 'customer', mustChangePassword: false } as never)
    vi.mocked(getMarketingOfferKind).mockRejectedValue(new Error('db busy'))
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ user: { id: 'u1' }, marketingOffer: null })
  })

  it('guests get no prompt and no lookup', async () => {
    vi.mocked(getServerUser).mockResolvedValue(null)
    const response = await GET()
    expect(await response.json()).toEqual({ user: null, marketingOffer: null })
    expect(getMarketingOfferKind).not.toHaveBeenCalled()
  })

  it('fails closed to a null user when session lookup throws', async () => {
    vi.mocked(getServerUser).mockRejectedValue(new Error('db unavailable'))
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ user: null })
  })
})
