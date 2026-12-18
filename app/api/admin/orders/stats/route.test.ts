import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getOrderMetrics, requireAdminPermission } = vi.hoisted(() => ({
  getOrderMetrics: vi.fn(),
  requireAdminPermission: vi.fn(),
}))

// The figures themselves are tested on real SQL in lib/admin/dashboard-metrics.test.ts.
vi.mock('@/lib/admin/dashboard-metrics', () => ({ getOrderMetrics }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission }))

import { GET } from './route'

const get = (qs = ''): Promise<Response> => GET(new NextRequest(`http://localhost/api/admin/orders/stats${qs}`))

beforeEach(() => {
  vi.clearAllMocks()
  requireAdminPermission.mockResolvedValue({ id: 'admin-1', platformRole: 'admin' })
  getOrderMetrics.mockResolvedValue({ orderCount: 4 })
})

describe('GET /api/admin/orders/stats', () => {
  it('requires the orders.read permission before reading anything', async () => {
    requireAdminPermission.mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    expect((await get()).status).toBe(403)
    expect(requireAdminPermission).toHaveBeenCalledWith('orders.read')
    expect(getOrderMetrics).not.toHaveBeenCalled()
  })

  it.each([['?days=7', 7], ['?days=90', 90], ['', 30], ['?days=99999', 30]])('charts an allowed period for "%s"', async (qs, days) => {
    const res = await get(qs)
    expect(await res.json()).toEqual({ orderCount: 4 })
    expect(getOrderMetrics).toHaveBeenCalledWith(days)
  })
})
