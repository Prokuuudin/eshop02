import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const txProductFindUnique = vi.hoisted(() => vi.fn())
const txProductUpdateMany = vi.hoisted(() => vi.fn())
const txProductFindUniqueOrThrow = vi.hoisted(() => vi.fn())
const txKeyValueFindUnique = vi.hoisted(() => vi.fn(() => Promise.resolve(null)))
const txProductCreate = vi.hoisted(() => vi.fn())
const txQueryRaw = vi.hoisted(() => vi.fn())
const txExecuteRaw = vi.hoisted(() => vi.fn())
const notifyPriceChangeMock = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const notifyRestockMock = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const deleteProductAnyMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true, products: [] })))
const deleteProductsAnyMock = vi.hoisted(() => vi.fn((ids: string[]) => Promise.resolve({ success: true, deletedCount: ids.length })))
const resetProductOverrideMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true, products: [] })))
const revalidateTagMock = vi.hoisted(() => vi.fn())

vi.mock('next/cache', () => ({ revalidateTag: revalidateTagMock }))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => unknown) => fn({
      product: {
        findUnique: txProductFindUnique,
        updateMany: txProductUpdateMany,
        findUniqueOrThrow: txProductFindUniqueOrThrow,
        findFirst: () => Promise.resolve(null),
        count: () => Promise.resolve(0),
        create: txProductCreate,
      },
      keyValueSetting: { findUnique: txKeyValueFindUnique },
      $queryRaw: txQueryRaw,
      $executeRaw: txExecuteRaw,
    }),
  },
}))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission: vi.fn() }))
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: vi.fn() }))
vi.mock('@/lib/product-overrides-store', () => ({
  applyProductOverride: (base: unknown) => base,
  getAdminProducts: vi.fn().mockResolvedValue([]),
  deleteProductAny: deleteProductAnyMock,
  deleteProductsAny: deleteProductsAnyMock,
  resetProductOverride: resetProductOverrideMock,
}))
vi.mock('@/lib/product-overrides-mapping', () => ({
  mapDbToProduct: (p: { id: string; title: string; price: number; stock: number }) => p,
  mapProductToDbCreate: (p: { id: string; title: string; price: number; stock: number; technicalSpecs?: Record<string, string> }) => ({
    id: p.id, isCustom: true, isDeleted: false, title: p.title, price: p.price, stock: p.stock, technicalSpecs: p.technicalSpecs,
  }),
}))
vi.mock('@/lib/product-news-notify', () => ({
  notifyPriceChange: notifyPriceChangeMock,
  notifyRestock: notifyRestockMock,
}))

import { requireAdminPermission } from '@/lib/server-auth'
import { DELETE, POST, PUT } from './route'

function putRequest(changes: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/products', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'p1', revision: 1, changes }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireAdminPermission).mockResolvedValue({ id: 'admin-1' } as never)
  txKeyValueFindUnique.mockResolvedValue(null)
  txProductUpdateMany.mockResolvedValue({ count: 1 })
})

const actor = { id: 'admin-1' }

it('fires notifyPriceChange when price actually changes', async () => {
  txProductFindUnique.mockResolvedValue({ id: 'p1', title: 'Shampoo', price: 10, stock: 5, revision: 1, isDeleted: false, isCustom: true, externalId: null })
  txProductFindUniqueOrThrow.mockResolvedValue({ id: 'p1', title: 'Shampoo', price: 8, stock: 5 })

  const res = await PUT(putRequest({ price: 8 }))

  expect(res.status).toBe(200)
  expect(notifyPriceChangeMock).toHaveBeenCalledWith('p1', 'Shampoo', 10, 8)
  expect(notifyRestockMock).not.toHaveBeenCalled()
})

it('fires notifyRestock when stock goes from 0 to positive', async () => {
  txProductFindUnique.mockResolvedValue({ id: 'p1', title: 'Shampoo', price: 10, stock: 0, revision: 1, isDeleted: false, isCustom: true, externalId: null })
  txProductFindUniqueOrThrow.mockResolvedValue({ id: 'p1', title: 'Shampoo', price: 10, stock: 20 })

  const res = await PUT(putRequest({ stock: 20 }))

  expect(res.status).toBe(200)
  expect(notifyRestockMock).toHaveBeenCalledWith('p1', 'Shampoo')
  expect(notifyPriceChangeMock).not.toHaveBeenCalled()
})

it('fires neither when price and stock are unchanged', async () => {
  txProductFindUnique.mockResolvedValue({ id: 'p1', title: 'Shampoo', price: 10, stock: 5, revision: 1, isDeleted: false, isCustom: true, externalId: null })
  txProductFindUniqueOrThrow.mockResolvedValue({ id: 'p1', title: 'Shampoo', price: 10, stock: 5 })

  const res = await PUT(putRequest({ title: 'Shampoo Deluxe' }))

  expect(res.status).toBe(200)
  expect(notifyPriceChangeMock).not.toHaveBeenCalled()
  expect(notifyRestockMock).not.toHaveBeenCalled()
})

it('invalidates homepage product caches after an edit', async () => {
  txProductFindUnique.mockResolvedValue({ id: 'p1', title: 'Shampoo', price: 10, stock: 5, revision: 1, isDeleted: false, isCustom: true, externalId: null })
  txProductFindUniqueOrThrow.mockResolvedValue({ id: 'p1', title: 'Shampoo Deluxe', price: 10, stock: 5 })

  const res = await PUT(putRequest({ title: 'Shampoo Deluxe' }))

  expect(res.status).toBe(200)
  expect(revalidateTagMock).toHaveBeenCalledWith('storefront-bestsellers', { expire: 0 })
  expect(revalidateTagMock).toHaveBeenCalledWith('storefront-sale-products', { expire: 0 })
  expect(revalidateTagMock).toHaveBeenCalledWith('storefront-categories', { expire: 0 })
  expect(revalidateTagMock).toHaveBeenCalledWith('storefront-brands', { expire: 0 })
})

it('bulk deletes unique selected product ids', async () => {
  const req = new NextRequest('http://localhost/api/admin/products', {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: ['p1', ' p2 ', 'p1'], permanently: true }),
  })

  const res = await DELETE(req)

  expect(res.status).toBe(200)
  expect(deleteProductsAnyMock).toHaveBeenCalledTimes(1)
  expect(deleteProductsAnyMock).toHaveBeenCalledWith(['p1', 'p2'], {
    actor,
    request: req,
  })
  await expect(res.json()).resolves.toMatchObject({ data: { deletedCount: 2 } })
})

it('passes the authenticated actor to a single archive move', async () => {
  const req = new NextRequest('http://localhost/api/admin/products', {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'p1', permanently: true }),
  })

  expect((await DELETE(req)).status).toBe(200)
  expect(deleteProductAnyMock).toHaveBeenCalledWith('p1', { actor, request: req })
  expect(resetProductOverrideMock).not.toHaveBeenCalled()
})

it('passes the authenticated actor to an override reset', async () => {
  const req = new NextRequest('http://localhost/api/admin/products', {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'p1' }),
  })

  expect((await DELETE(req)).status).toBe(200)
  expect(resetProductOverrideMock).toHaveBeenCalledWith('p1', { actor, request: req })
  expect(deleteProductAnyMock).not.toHaveBeenCalled()
})

it('does not mutate products when catalog.update is denied', async () => {
  vi.mocked(requireAdminPermission).mockResolvedValue(new NextResponse(null, { status: 403 }) as never)
  const req = new NextRequest('http://localhost/api/admin/products', {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'p1', permanently: true }),
  })

  expect((await DELETE(req)).status).toBe(403)
  expect(deleteProductAnyMock).not.toHaveBeenCalled()
  expect(deleteProductsAnyMock).not.toHaveBeenCalled()
  expect(resetProductOverrideMock).not.toHaveBeenCalled()
})

describe('POST with variant options linked to stock products', () => {
  const linkedSpecs = {
    __variantGroupsJson: JSON.stringify([{ name: 'Shade', required: true, options: [{ value: 'A', productId: 'c1' }, { value: 'B', productId: 'c2' }] }]),
    __variantParentId: 'forged-parent',
  }
  const postRequest = (technicalSpecs: Record<string, string>) => new NextRequest('http://localhost/api/admin/products', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ product: { id: 'new-parent', title: 'Color cream', brand: 'B', category: 'hair', price: 10, stock: 0, technicalSpecs } }),
  })

  beforeEach(() => {
    txProductCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => data)
    txQueryRaw.mockImplementation(async (_s: TemplateStringsArray, ids: string[]) => ids.map((id) => ({ id, isDeleted: false, technicalSpecs: null })))
    txExecuteRaw.mockResolvedValue(1)
  })

  it('links the children in the create transaction and never stores an incoming parent mark', async () => {
    const res = await POST(postRequest(linkedSpecs))

    expect(res.status).toBe(200)
    const data = txProductCreate.mock.calls[0][0].data as { technicalSpecs: Record<string, string> }
    expect(data.technicalSpecs).not.toHaveProperty('__variantParentId')
    expect(txQueryRaw).toHaveBeenCalledTimes(1)
    expect(txExecuteRaw).toHaveBeenCalledTimes(1)
    expect(txExecuteRaw.mock.calls[0].slice(1)).toEqual(expect.arrayContaining(['new-parent', ['c1', 'c2']]))
  })

  it('returns 400 for unparseable variant groups without creating the product', async () => {
    const res = await POST(postRequest({ __variantGroupsJson: '[{"name":' }))

    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toMatchObject({ error: 'invalid_variant_groups' })
    expect(txProductCreate).not.toHaveBeenCalled()
  })

  it('returns 409 when a child is linked to another parent', async () => {
    txQueryRaw.mockImplementation(async (_s: TemplateStringsArray, ids: string[]) => ids.map((id) => ({
      id, isDeleted: false, technicalSpecs: id === 'c2' ? { __variantParentId: 'other' } : null,
    })))

    const res = await POST(postRequest(linkedSpecs))

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({ error: 'child_linked_elsewhere' })
    expect(txExecuteRaw).not.toHaveBeenCalled()
  })
})
