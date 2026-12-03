import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const m = vi.hoisted(() => ({
  getServerUser: vi.fn(),
  claim: vi.fn(),
  accept: vi.fn(),
  decline: vi.fn(),
}))
vi.mock('@/lib/server-auth', () => ({ getServerUser: m.getServerUser }))
vi.mock('@/lib/marketing-offer', () => ({
  claimMarketingOffer: m.claim,
  acceptMarketingOffer: m.accept,
  declineMarketingOffer: m.decline,
}))

import { POST } from './route'

const post = (body: unknown) => POST(new NextRequest('http://localhost/api/marketing-offer', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
}))

describe('POST /api/marketing-offer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.getServerUser.mockResolvedValue({ id: 'u1', email: 'u1@example.test' })
  })

  it('requires a full session (onboarding sessions are refused by getServerUser)', async () => {
    m.getServerUser.mockResolvedValue(null)
    expect((await post({ action: 'accept', kind: 'modal' })).status).toBe(401)
    expect(m.accept).not.toHaveBeenCalled()
  })

  it.each([{}, { action: 'accept' }, { action: 'grant', kind: 'modal' }, { action: 'show', kind: 'popup' }])('rejects %o', async (body) => {
    expect((await post(body)).status).toBe(400)
  })

  it('show answers whether this tab may display the prompt', async () => {
    m.claim.mockResolvedValue(false)
    expect(await (await post({ action: 'show', kind: 'banner' })).json()).toEqual({ show: false })
    expect(m.claim).toHaveBeenCalledWith('u1', 'banner')
  })

  it('decline stores the decision for the signed-in user only', async () => {
    expect((await post({ action: 'decline', kind: 'modal' })).status).toBe(200)
    expect(m.decline).toHaveBeenCalledWith('u1', 'modal')
  })

  it.each(['subscribed', 'already_subscribed'])('accept %s -> 200', async (status) => {
    m.accept.mockResolvedValue(status)
    const res = await post({ action: 'accept', kind: 'modal' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, status })
  })

  it.each(['blocked', 'unavailable'])('accept %s -> 409, never a false success', async (status) => {
    m.accept.mockResolvedValue(status)
    const res = await post({ action: 'accept', kind: 'banner' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: status })
  })

  it('a failed save is a 500, not a success', async () => {
    m.accept.mockRejectedValue(new Error('db down'))
    expect((await post({ action: 'accept', kind: 'modal' })).status).toBe(500)
  })
})
