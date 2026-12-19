import { beforeEach, describe, expect, it, vi } from 'vitest'

const { resolveLineItemsMock, evaluatePromoCampaignsMock, getServerUserMock, rateLimitMock } = vi.hoisted(() => ({
  resolveLineItemsMock: vi.fn(),
  evaluatePromoCampaignsMock: vi.fn(),
  getServerUserMock: vi.fn(),
  rateLimitMock: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: rateLimitMock }))
vi.mock('@/lib/prisma', () => ({ prisma: { marker: 'db' } }))
vi.mock('@/lib/server-auth', () => ({ getServerUser: getServerUserMock }))
vi.mock('@/lib/server-pricing', () => ({ resolveLineItems: resolveLineItemsMock }))
vi.mock('@/lib/promo-campaigns', () => ({ evaluatePromoCampaigns: evaluatePromoCampaignsMock }))

import { POST } from './route'
import { PricingComplexityError } from '@/lib/cart-limits'

describe('POST /api/promo/campaigns/evaluate', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rateLimitMock.mockResolvedValue({ limited: false, remaining: 59, resetAt: Date.now() + 60_000 })
    getServerUserMock.mockResolvedValue({ id: 'u1', email: 'user@example.com' })
    resolveLineItemsMock.mockResolvedValue([{ id: 'p1', quantity: 1, price: 10, fromCatalog: true }])
    evaluatePromoCampaignsMock.mockResolvedValue({
      campaignId: 'line-sale', discount: 2, eligibleAmount: 10, freeShipping: true,
    })
  })

  it('evaluates line campaigns from authoritative cart items', async () => {
    const response = await POST(new Request('http://localhost/api/promo/campaigns/evaluate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ id: 'p1', quantity: 1, price: 0.01 }] }),
    }) as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      campaignId: 'line-sale', discount: 2, eligibleAmount: 10, freeShipping: true,
    })
    expect(resolveLineItemsMock).toHaveBeenCalledWith([{ id: 'p1', quantity: 1, price: 0.01 }], { marker: 'db' })
    expect(evaluatePromoCampaignsMock).toHaveBeenCalledWith(expect.any(Array), { marker: 'db' })
  })

  it.each([
    ['51 lines', Array.from({ length: 51 }, (_, i) => ({ id: `p${i}`, quantity: 1 }))],
    ['1001 units of one product', [{ id: 'p1', quantity: 1_001 }]],
    ['10001 total units', Array.from({ length: 11 }, (_, i) => ({ id: `p${i}`, quantity: i === 10 ? 1 : 1000 }))],
    ['500 repeated rows', Array.from({ length: 500 }, (_, i) => ({ id: `p${i % 2}`, quantity: 1000 }))],
    ['duplicate variant in a different option order', [{ id: 'p1', quantity: 1, variantKey: JSON.stringify([['Size', 'M'], ['Color', 'Red']]) }, { id: 'p1', quantity: 1, variantKey: JSON.stringify([['Color', 'Red'], ['Size', 'M']]) }]],
    ['a line that is not an object', [null]],
  ])('refuses %s before any work', async (_, items) => {
    const response = await POST(new Request('http://localhost/api/promo/campaigns/evaluate', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }),
    }) as never)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_items' })
    expect(resolveLineItemsMock).not.toHaveBeenCalled()
    expect(evaluatePromoCampaignsMock).not.toHaveBeenCalled()
  })

  it('accepts a large B2B cart', async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, quantity: 200 }))
    const response = await POST(new Request('http://localhost/api/promo/campaigns/evaluate', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }),
    }) as never)
    expect(response.status).toBe(200)
  })

  it('throttles repeated authenticated quotes before pricing', async () => {
    rateLimitMock.mockResolvedValue({ limited: true, resetAt: Date.now() + 60_000 })
    const response = await POST(new Request('http://localhost/api/promo/campaigns/evaluate', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ id: 'p1', quantity: 1 }] }),
    }) as never)
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBeTruthy()
    expect(rateLimitMock).toHaveBeenCalledWith('campaign-evaluate:u1', expect.any(Object))
    expect(resolveLineItemsMock).not.toHaveBeenCalled()
  })

  it('reports an unaffordable calculation instead of a zero discount', async () => {
    evaluatePromoCampaignsMock.mockRejectedValueOnce(new PricingComplexityError())
    const response = await POST(new Request('http://localhost/api/promo/campaigns/evaluate', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ id: 'p1', quantity: 1 }] }),
    }) as never)
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ error: 'pricing_too_complex' })
  })

  it('rejects guests before resolving any catalog price', async () => {
    getServerUserMock.mockResolvedValue(null)
    const response = await POST(new Request('http://localhost/api/promo/campaigns/evaluate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ id: 'p1', quantity: 1 }] }),
    }) as never)
    expect(response.status).toBe(401)
    const body = await response.json()
    expect(body).toEqual({ error: 'unauthorized' })
    expect(body).not.toHaveProperty('eligibleAmount')
    expect(body).not.toHaveProperty('discount')
    expect(resolveLineItemsMock).not.toHaveBeenCalled()
    expect(evaluatePromoCampaignsMock).not.toHaveBeenCalled()
  })
})
