import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getAbcAnalysis, requireAdminPermission } = vi.hoisted(() => ({
  getAbcAnalysis: vi.fn(),
  requireAdminPermission: vi.fn(),
}))

vi.mock('@/lib/admin/analytics-metrics', () => ({ getAbcAnalysis }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission }))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))

import { GET } from './route'

// The figures themselves are tested on real SQL in lib/admin/analytics-metrics.test.ts.
const get = (query = ''): Promise<Response> => GET(new NextRequest(`http://localhost/api/admin/analytics/abc${query}`))

beforeEach(() => {
  vi.clearAllMocks()
  requireAdminPermission.mockResolvedValue({ id: 'admin-1' })
})

describe('GET /api/admin/analytics/abc', () => {
  it('requires orders.read before reading any sales', async () => {
    requireAdminPermission.mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    expect((await get()).status).toBe(403)
    expect(requireAdminPermission).toHaveBeenCalledWith('orders.read')
    expect(getAbcAnalysis).not.toHaveBeenCalled()
  })

  it('passes the filters and the page on, and caps the page size', async () => {
    getAbcAnalysis.mockResolvedValue({ rows: [], total: 31 })
    const response = await get('?period=90d&page=2&pageSize=999&grade=B&xyz=Y&search=%20mask%20')
    expect(await response.json()).toEqual({ rows: [], total: 31, page: 2, pageSize: 100, period: '90d' })
    expect(getAbcAnalysis).toHaveBeenCalledWith({ period: '90d', grade: 'B', xyz: 'Y', search: 'mask', limit: 100, offset: 100 })
  })

  it('falls back to all time without filters', async () => {
    getAbcAnalysis.mockResolvedValue({ rows: [], total: 0 })
    await get('?period=toString&grade=D&xyz=none&page=-3')
    expect(getAbcAnalysis).toHaveBeenCalledWith({ period: 'all', grade: null, xyz: null, search: '', limit: 25, offset: 0 })
  })

  it('exports all filtered rows as UTF-8 CSV and names a missing XYZ group', async () => {
    const row = { id: 'p1', title: 'Mask "Gold"', brand: 'Brand', qty: 2, goodsValue: 30.5, share: 1, cumShare: 1, grade: 'A', xyzGrade: null, variationCoeff: null }
    getAbcAnalysis.mockResolvedValue({ rows: [row, { ...row, id: 'p2', xyzGrade: 'X', variationCoeff: 0.05 }], total: 2 })
    const response = await get('?period=30d&page=3&export=csv')
    expect(response.headers.get('content-type')).toContain('text/csv')
    expect(response.headers.get('content-disposition')).toContain('abc-analysis-30d.csv')
    const lines = (await response.text()).split('\r\n')
    expect(lines[0]).toContain('"Goods value, EUR"')
    expect(lines[1]).toBe('"p1","Mask ""Gold""","Brand","2","30.5","1","1","A","insufficient data",""')
    expect(lines[2]).toContain('"X","0.05"')
    expect(getAbcAnalysis).toHaveBeenCalledWith(expect.objectContaining({ limit: 100_000, offset: 0 }))
  })

  it('answers 500, not zeroes, when the figures cannot be read', async () => {
    getAbcAnalysis.mockRejectedValue(new Error('db down'))
    const response = await get()
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'server_error' })
  })
})
