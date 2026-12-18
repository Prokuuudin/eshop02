import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { requireAdminPermission, getStockList, getStockMetrics } = vi.hoisted(() => ({
  requireAdminPermission: vi.fn(), getStockList: vi.fn(), getStockMetrics: vi.fn(),
}))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission }))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/admin/dashboard-metrics', () => ({ getStockList, getStockMetrics, LOW_STOCK_MAX: 5 }))
import { GET } from './route'

const get = (query = ''): Promise<Response> => GET(new NextRequest(`https://shop.test/api/admin/stock-alerts${query}`))
const PRODUCT = { id: 'p1', title: 'T', brand: 'B', category: 'hair', stock: 2, sku: 'S', price: 10, synced: true }

describe('GET /api/admin/stock-alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    requireAdminPermission.mockResolvedValue({ id: 'admin' })
    getStockList.mockResolvedValue({ products: [PRODUCT], total: 101, productCount: 10, unlinkedCount: 4 })
    getStockMetrics.mockResolvedValue({ outOfStock: 2, lowStock: 3, unconfirmedLow: 1 })
  })

  it('requires catalog.read permission before querying products', async () => {
    requireAdminPermission.mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    expect((await get()).status).toBe(403)
    expect(getStockList).not.toHaveBeenCalled()
    expect(getStockMetrics).not.toHaveBeenCalled()
  })

  it('answers with the page of products and the counts of the dashboard', async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      products: [PRODUCT], total: 101, productCount: 10, outCount: 2, lowCount: 3, unlinkedLowCount: 1,
      unconfirmedCount: 4, page: 1, limit: 50, totalPages: 3,
    })
    expect(getStockList).toHaveBeenCalledWith({ group: 'low', threshold: 5, search: '', linkedOnly: false, limit: 50, offset: 0 })
  })

  it('clamps pagination and uses one threshold for the list and the counts', async () => {
    const json = await (await get('?page=-2&limit=999&threshold=8&q=%20test%20')).json()
    expect(json).toMatchObject({ page: 1, limit: 100 })
    expect(getStockList).toHaveBeenCalledWith({ group: 'low', threshold: 8, search: 'test', linkedOnly: false, limit: 100, offset: 0 })
    expect(getStockMetrics).toHaveBeenCalledWith(expect.anything(), 8)
  })

  it.each([
    ['out', 'out', true, false], ['unlinked', 'unlinked', true, false], ['all', 'all', true, true], ['all', 'all', false, false], ['bogus', 'low', true, false],
  ])('filter=%s lists the group %s; hiding unlinked products (%s) matters only among all', async (filter, group, hide, linkedOnly) => {
    await get(`?filter=${filter}&hideUnconfirmed=${hide}&page=3`)
    expect(getStockList).toHaveBeenCalledWith(expect.objectContaining({ group, linkedOnly, offset: 100 }))
  })

  it('answers 500 when the stock cannot be read', async () => {
    getStockMetrics.mockRejectedValue(new Error('db down'))
    expect((await get()).status).toBe(500)
  })
})
