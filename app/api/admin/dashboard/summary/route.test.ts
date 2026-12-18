import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const { getCustomerMetrics, getStockMetrics, requireAdminPermission } = vi.hoisted(() => ({
  getCustomerMetrics: vi.fn(),
  getStockMetrics: vi.fn(),
  requireAdminPermission: vi.fn(),
}))
vi.mock('@/lib/admin/dashboard-metrics', () => ({ getCustomerMetrics, getStockMetrics }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission }))

import { GET } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  requireAdminPermission.mockResolvedValue({ id: 'admin-1', platformRole: 'admin' })
})

describe('GET /api/admin/dashboard/summary', () => {
  it.each(['customers.read', 'catalog.read'])('refuses a caller without %s', async (missing) => {
    requireAdminPermission.mockImplementation(async (permission: string) =>
      permission === missing ? NextResponse.json({ error: 'forbidden' }, { status: 403 }) : { id: 'staff' })
    expect((await GET()).status).toBe(403)
    expect(getCustomerMetrics).not.toHaveBeenCalled()
    expect(getStockMetrics).not.toHaveBeenCalled()
  })

  it('returns the figures at the top level, where the dashboard reads them', async () => {
    const customers = { activated: 3, newLast7Days: 1, activationDateUnknown: 0 }
    const stock = { outOfStock: 2, lowStock: 5, unconfirmedLow: 1 }
    getCustomerMetrics.mockResolvedValue(customers)
    getStockMetrics.mockResolvedValue(stock)
    expect(await (await GET()).json()).toEqual({ customers, stock })
  })
})
