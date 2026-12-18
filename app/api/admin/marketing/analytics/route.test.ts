import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getPromoAnalytics, requireAdminPermission } = vi.hoisted(() => ({
  getPromoAnalytics: vi.fn(),
  requireAdminPermission: vi.fn(),
}))

vi.mock('@/lib/admin/analytics-metrics', () => ({ getPromoAnalytics }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission }))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))

import { GET } from './route'

// The figures themselves are tested on real SQL in lib/admin/analytics-metrics.test.ts.
const get = (query = ''): Promise<Response> => GET(new NextRequest(`http://localhost/api/admin/marketing/analytics${query}`))

beforeEach(() => {
  vi.clearAllMocks()
  requireAdminPermission.mockResolvedValue({ id: 'admin-1' })
})

describe('GET /api/admin/marketing/analytics', () => {
  it('requires orders.read before reading any sales', async () => {
    requireAdminPermission.mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    expect((await get()).status).toBe(403)
    expect(requireAdminPermission).toHaveBeenCalledWith('orders.read')
    expect(getPromoAnalytics).not.toHaveBeenCalled()
  })

  it.each([
    ['', 30], ['?period=7d', 7], ['?period=30d', 30], ['?period=90d', 90], ['?period=all', null],
    ['?period=bogus', 30], ['?period=toString', 30],
  ])('answers %s with the shared figures', async (query, days) => {
    const figures = { paidOrderCount: 2 }
    getPromoAnalytics.mockResolvedValue(figures)
    const response = await get(query)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(figures)
    expect(getPromoAnalytics).toHaveBeenCalledWith(days)
  })

  it('answers 500, not zeroes, when the figures cannot be read', async () => {
    getPromoAnalytics.mockRejectedValue(new Error('db down'))
    const response = await get()
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'server_error' })
  })
})
