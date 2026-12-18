import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getSalesAnalytics, requireAdminPermission } = vi.hoisted(() => ({
  getSalesAnalytics: vi.fn(),
  requireAdminPermission: vi.fn(),
}))

vi.mock('@/lib/admin/dashboard-metrics', () => ({ getSalesAnalytics }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission }))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))

import { GET } from './route'

const get = (query = ''): Promise<Response> => GET(new NextRequest(`http://localhost/api/admin/sales/analytics${query}`))

beforeEach(() => {
  vi.clearAllMocks()
  requireAdminPermission.mockResolvedValue({ id: 'admin-1' })
})

describe('GET /api/admin/sales/analytics', () => {
  it('requires orders.read before reading any sales', async () => {
    requireAdminPermission.mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    expect((await get()).status).toBe(403)
    expect(requireAdminPermission).toHaveBeenCalledWith('orders.read')
    expect(getSalesAnalytics).not.toHaveBeenCalled()
  })

  it.each([
    ['', 30], ['?period=7d', 7], ['?period=30d', 30], ['?period=90d', 90], ['?period=all', null],
    ['?period=bogus', 30], ['?period=toString', 30],
  ])('answers %s with the shared figures', async (query, days) => {
    const analytics = { orderCount: 3, paidOrderCount: 2, revenue: 46.81 }
    getSalesAnalytics.mockResolvedValue(analytics)
    const response = await get(query)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(analytics)
    expect(getSalesAnalytics).toHaveBeenCalledWith(days)
  })

  it('answers 500 when the figures cannot be read', async () => {
    getSalesAnalytics.mockRejectedValue(new Error('db down'))
    expect((await get()).status).toBe(500)
  })
})
