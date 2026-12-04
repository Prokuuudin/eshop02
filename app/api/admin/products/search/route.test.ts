import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

vi.mock('@/lib/server-auth', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ id: 'admin' }),
  requireAdminPermission: vi.fn().mockResolvedValue({ id: 'admin' }),
}))
vi.mock('@/lib/prisma', () => ({ prisma: { product: { findMany: vi.fn() } } }))

import { prisma } from '@/lib/prisma'
import { requireAdminPermission } from '@/lib/server-auth'
import { GET } from './route'

describe('GET /api/admin/products/search', () => {
  beforeEach(() => vi.clearAllMocks())

  it('searches by SKU and returns fields needed when adding an order item', async () => {
    vi.mocked(prisma.product.findMany).mockResolvedValue([{
      id: 'product-1',
      title: 'Repair Shampoo',
      brand: 'Pro',
      image: '/product.jpg',
      isActive: true,
      sku: 'RP-001',
      price: 12.5,
      stock: 7,
    }] as never)

    const response = await GET(new NextRequest('https://shop.test/api/admin/products/search?q=RP-001'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(prisma.product.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([{ sku: { contains: 'RP-001', mode: 'insensitive' } }]),
      }),
    }))
    expect(body.data.products).toEqual([expect.objectContaining({
      id: 'product-1', sku: 'RP-001', price: 12.5, stock: 7,
    })])
  })

  it('resolves an exact, case-insensitive SKU list with the parent mark and without prices', async () => {
    vi.mocked(prisma.product.findMany).mockResolvedValue([
      { id: 'c1', title: 'Shade 1', sku: 'SH-001', isActive: false, stock: 3, technicalSpecs: { __variantParentId: 'parent-9' } },
      { id: 'c2', title: 'Shade 2', sku: 'sh-002', isActive: true, stock: 0, technicalSpecs: null },
    ] as never)

    const response = await GET(new NextRequest('https://shop.test/api/admin/products/search?skus=SH-001,%20SH-002%20,,SH-404'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(requireAdminPermission).toHaveBeenCalledWith('catalog.update')
    expect(prisma.product.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        isDeleted: false,
        OR: [
          { sku: { equals: 'SH-001', mode: 'insensitive' } },
          { sku: { equals: 'SH-002', mode: 'insensitive' } },
          { sku: { equals: 'SH-404', mode: 'insensitive' } },
        ],
      },
    }))
    expect(body.data.products).toEqual([
      { id: 'c1', title: 'Shade 1', sku: 'SH-001', isActive: false, stock: 3, variantParentId: 'parent-9' },
      { id: 'c2', title: 'Shade 2', sku: 'sh-002', isActive: true, stock: 0, variantParentId: null },
    ])
  })

  it('caps the SKU list at 100 entries', async () => {
    vi.mocked(prisma.product.findMany).mockResolvedValue([] as never)
    const skus = Array.from({ length: 150 }, (_, index) => `SKU-${index}`).join(',')

    await GET(new NextRequest(`https://shop.test/api/admin/products/search?skus=${skus}`))

    const where = vi.mocked(prisma.product.findMany).mock.calls[0][0]!.where as { OR: unknown[] }
    expect(where.OR).toHaveLength(100)
  })

  it('requires catalog.update for SKU resolution', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValueOnce(new NextResponse(null, { status: 403 }) as never)

    const response = await GET(new NextRequest('https://shop.test/api/admin/products/search?skus=SH-001'))

    expect(response.status).toBe(403)
    expect(prisma.product.findMany).not.toHaveBeenCalled()
  })
})
