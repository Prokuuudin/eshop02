import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getCohorts, requireAdminPermission } = vi.hoisted(() => ({
  getCohorts: vi.fn(),
  requireAdminPermission: vi.fn(),
}))

vi.mock('@/lib/admin/analytics-metrics', () => ({ getCohorts }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission }))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))

import { GET } from './route'

// The figures themselves are tested on real SQL in lib/admin/analytics-metrics.test.ts.
const get = (query = ''): Promise<Response> => GET(new NextRequest(`http://localhost/api/admin/analytics/cohorts${query}`))

beforeEach(() => {
  vi.clearAllMocks()
  requireAdminPermission.mockResolvedValue({ id: 'admin-1' })
})

describe('GET /api/admin/analytics/cohorts', () => {
  it('requires orders.read before reading any sales', async () => {
    requireAdminPermission.mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    expect((await get()).status).toBe(403)
    expect(requireAdminPermission).toHaveBeenCalledWith('orders.read')
    expect(getCohorts).not.toHaveBeenCalled()
  })

  it.each([
    ['', 12], ['?months=6', 6], ['?months=12', 12], ['?months=24', 24], ['?months=36', 36], ['?months=7', 12], ['?months=all', 12],
  ])('answers %s with the report months', async (query, months) => {
    const figures = { cohorts: [] }
    getCohorts.mockResolvedValue(figures)
    const response = await get(query)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(figures)
    expect(getCohorts).toHaveBeenCalledWith(months)
  })

  it('answers 500, not zeroes, when the figures cannot be read', async () => {
    getCohorts.mockRejectedValue(new Error('db down'))
    const response = await get()
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'server_error' })
  })
})
