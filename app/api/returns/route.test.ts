import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const tx = {
  order: { findUnique: vi.fn() },
  returnRequest: { findMany: vi.fn(), create: vi.fn() },
}

// vi.mock factories are hoisted above regular top-level statements, so any
// value referenced *directly* inside one (not deferred inside a nested
// closure, like `tx` is above via `(callback) => callback(tx)`) must itself
// be created with vi.hoisted to avoid a TDZ ReferenceError.
const returnRequestTop = vi.hoisted(() => ({ findMany: vi.fn(), count: vi.fn() }))
const orderTop = vi.hoisted(() => ({ findMany: vi.fn() }))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    returnRequest: returnRequestTop,
    order: orderTop,
  },
}))
vi.mock('@/lib/server-auth', () => ({ getServerUser: vi.fn() }))

import { getServerUser } from '@/lib/server-auth'
import { GET, POST } from './route'

const ORDER = { items: [{ id: 'p1', price: 10, quantity: 3 }], discount: 0, delivery: 5, total: 35, paymentStatus: 'paid' }

const request = (items: Array<{ productId: string; quantity: number; lineKey?: string }>, extra: Record<string, unknown> = {}) => new NextRequest(
  'http://localhost/api/returns',
  { method: 'POST', body: JSON.stringify({ orderId: 'o1', reason: 'defective', items, ...extra }) },
)

describe('POST /api/returns reservations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: 'buyer@example.com', platformRole: 'customer' } as never)
    tx.order.findUnique.mockResolvedValue({
      id: 'o1', userId: 'u1', email: 'buyer@example.com', ...ORDER,
    })
    tx.returnRequest.create.mockResolvedValue({ id: 'r-new' })
  })

  it('refuses another account even when the e-mail matches, and an order without an owner', async () => {
    tx.order.findUnique.mockResolvedValue({ id: 'o1', userId: 'victim', email: 'buyer@example.com', ...ORDER })
    expect((await POST(request([{ productId: 'p1', quantity: 1 }]))).status).toBe(403)
    tx.order.findUnique.mockResolvedValue({ id: 'o1', userId: null, email: 'buyer@example.com', ...ORDER })
    expect((await POST(request([{ productId: 'p1', quantity: 1 }]))).status).toBe(403)
    expect(tx.returnRequest.create).not.toHaveBeenCalled()
  })

  it('lets the owner return an order placed with a different contact e-mail, and keeps that contact', async () => {
    tx.order.findUnique.mockResolvedValue({ id: 'o1', userId: 'u1', email: 'typed@example.com', ...ORDER })
    tx.returnRequest.findMany.mockResolvedValue([])
    expect((await POST(request([{ productId: 'p1', quantity: 1 }]))).status).toBe(201)
    expect(tx.returnRequest.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ email: 'typed@example.com' }) }))
  })

  it('includes quantities reserved by earlier returns', async () => {
    tx.returnRequest.findMany.mockResolvedValue([{ items: [{ productId: 'p1', quantity: 2 }] }])
    const response = await POST(request([{ productId: 'p1', quantity: 2 }]))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'quantity_exceeds_order', productId: 'p1' })
    expect(tx.returnRequest.create).not.toHaveBeenCalled()
  })

  it('aggregates duplicate product rows in the same request', async () => {
    tx.returnRequest.findMany.mockResolvedValue([])
    const response = await POST(request([
      { productId: 'p1', quantity: 2 }, { productId: 'p1', quantity: 2 },
    ]))
    expect(response.status).toBe(400)
    expect(tx.returnRequest.create).not.toHaveBeenCalled()
  })

  it('does not reserve quantities from rejected return requests', async () => {
    tx.returnRequest.findMany.mockResolvedValue([])
    await POST(request([{ productId: 'p1', quantity: 1 }]))
    expect(tx.returnRequest.findMany).toHaveBeenCalledWith({
      where: { orderId: 'o1', status: { not: 'rejected' } },
      select: { items: true, refundAmount: true, status: true },
    })
  })

  it('uses the order customer identity when an admin creates the return', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ email: 'admin@example.com', name: 'Admin', platformRole: 'admin' } as never)
    tx.order.findUnique.mockResolvedValue({
      id: 'o1', email: 'buyer@example.com', firstName: 'Buyer', lastName: 'Person', phone: '+3711',
      ...ORDER,
    })
    tx.returnRequest.findMany.mockResolvedValue([])
    await POST(request([{ productId: 'p1', quantity: 1 }]))
    expect(tx.returnRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ firstName: 'Buyer', lastName: 'Person', email: 'buyer@example.com', phone: '+3711' }),
    })
  })
})

describe('POST /api/returns refund amount', () => {
  const rule = { campaignId: 'g', giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }
  const created = () => tx.returnRequest.create.mock.calls[0][0].data as { refundAmount: number; items: unknown[] }
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: 'buyer@example.com', platformRole: 'customer' } as never)
    tx.returnRequest.create.mockResolvedValue({ id: 'r-new' })
    tx.returnRequest.findMany.mockResolvedValue([])
    tx.order.findUnique.mockResolvedValue({
      id: 'o1', userId: 'u1', discount: 8, delivery: 5, total: 24, paymentStatus: 'paid', items: [
        { id: 'p1', lineKey: 'p1::Size=L', price: 10, quantity: 1, promotionRules: [rule] },
        { id: 'p1', lineKey: 'p1::Size=S', price: 9, quantity: 1, promotionRules: [rule] },
        { id: 'p2', price: 8, quantity: 1, promotionRules: [rule], promotionDiscount: 8, promotionDiscountedUnits: 1, promotionId: 'g' },
      ],
    })
  })

  it('refunds nothing for the free unit and stores the line of a variant', async () => {
    expect((await POST(request([{ productId: 'p2', quantity: 1 }]))).status).toBe(201)
    expect(created().refundAmount).toBe(0)
    tx.returnRequest.create.mockClear()
    expect((await POST(request([{ productId: 'p1', lineKey: 'p1::Size=S', quantity: 1 }]))).status).toBe(201)
    expect(created()).toMatchObject({ refundAmount: 1, items: [{ productId: 'p1', lineKey: 'p1::Size=S', quantity: 1 }] })
  })

  it('never exceeds the payment together with earlier returns', async () => {
    tx.returnRequest.findMany.mockResolvedValue([{ items: [{ productId: 'p1', lineKey: 'p1::Size=L', quantity: 1 }], refundAmount: 2, status: 'approved' }])
    await POST(request([{ productId: 'p1', lineKey: 'p1::Size=S', quantity: 1 }, { productId: 'p2', quantity: 1 }]))
    expect(created().refundAmount).toBe(17)
  })

  it('previews the amount without creating a request', async () => {
    const response = await POST(request([{ productId: 'p1', lineKey: 'p1::Size=L', quantity: 1 }], { preview: true }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ refundAmount: 2, preliminary: false })
    expect(tx.returnRequest.create).not.toHaveBeenCalled()
  })

  it('tells when the amount is only an estimate, and when there is no money to refund', async () => {
    const order = { id: 'o1', userId: 'u1', ...ORDER, discount: 6, total: 29 }
    const preview = async () => (await POST(request([{ productId: 'p1', quantity: 1 }], { preview: true }))).json()
    tx.order.findUnique.mockResolvedValue(order)
    expect(await preview()).toEqual({ refundAmount: 8, preliminary: true, preliminaryReason: 'discount_unknown' })
    tx.order.findUnique.mockResolvedValue({ ...order, paymentStatus: 'unpaid' })
    expect(await preview()).toEqual({ refundAmount: 0, preliminary: true, preliminaryReason: 'discount_unknown', blocked: 'order_not_paid' })
  })

  it('does not treat the estimate of an open request as money already refunded', async () => {
    tx.order.findUnique.mockResolvedValue({ id: 'o1', userId: 'u1', ...ORDER })
    tx.returnRequest.findMany.mockResolvedValue([{ items: [{ productId: 'p1', quantity: 1 }], refundAmount: 25, status: 'pending' }])
    expect(await (await POST(request([{ productId: 'p1', quantity: 1 }], { preview: true }))).json()).toEqual({ refundAmount: 10, preliminary: false })
  })
})

describe('GET /api/returns', () => {
  const sampleRow = {
    id: 'r1', orderId: 'o1', createdAt: new Date('2026-01-01T00:00:00.000Z'),
    status: 'pending', reason: 'defective', comment: null, items: [],
    refundAmount: 10, firstName: 'A', lastName: 'B', email: 'customer@example.com',
    phone: '', resolution: null, resolvedAt: null,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    returnRequestTop.findMany.mockResolvedValue([sampleRow])
    returnRequestTop.count.mockResolvedValue(1)
    orderTop.findMany.mockResolvedValue([{ id: 'o1', discount: 0, delivery: 0, total: 10, paymentStatus: 'paid', items: [{ id: 'p1', title: 'Shampoo', price: 10, quantity: 1, image: '/p.jpg' }] }])
  })

  it('admin with no ?email= gets the unfiltered list (existing /admin/returns behavior unchanged)', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ email: 'admin@example.com', platformRole: 'admin' } as never)
    const response = await GET(new NextRequest('http://localhost/api/returns?take=200'))
    expect(response.status).toBe(200)
    expect(returnRequestTop.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} })
    )
  })

  it('enriches persisted return quantities with the historical order item snapshot', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ email: 'admin@example.com', platformRole: 'admin' } as never)
    returnRequestTop.findMany.mockResolvedValue([{ ...sampleRow, items: [{ productId: 'p1', quantity: 1 }] }])
    const response = await GET(new NextRequest('http://localhost/api/returns'))
    const body = await response.json() as { returns: Array<{ items: unknown[] }> }
    expect(body.returns[0].items).toEqual([{ productId: 'p1', quantity: 1, title: 'Shampoo', price: 10, image: '/p.jpg' }])
  })

  it('marks returns whose amount is only an estimate for staff', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ email: 'admin@example.com', platformRole: 'admin' } as never)
    const read = async () => (await (await GET(new NextRequest('http://localhost/api/returns'))).json()).returns[0]
    expect(await read()).not.toHaveProperty('refundPreliminary')
    orderTop.findMany.mockResolvedValue([{ id: 'o1', ...ORDER, discount: 6, total: 29 }])
    expect((await read()).refundPreliminary).toBe(true)
  })

  it('admin with ?email= scopes the query to that customer', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ email: 'admin@example.com', platformRole: 'admin' } as never)
    const response = await GET(new NextRequest('http://localhost/api/returns?email=Customer@Example.com'))
    expect(response.status).toBe(200)
    expect(returnRequestTop.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: { equals: 'customer@example.com', mode: 'insensitive' } } })
    )
    const body = await response.json() as { returns: Array<{ email: string }> }
    expect(body.returns).toHaveLength(1)
    expect(body.returns[0].email).toBe('customer@example.com')
  })

  it('non-admin only sees returns of orders they own, ignoring ?email=', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: 'buyer@example.com', platformRole: 'customer' } as never)
    orderTop.findMany.mockResolvedValue([{ id: 'o1', items: [] }])
    await GET(new NextRequest('http://localhost/api/returns?email=someone-else@example.com'))
    expect(orderTop.findMany).toHaveBeenCalledWith({ where: { userId: 'u1' }, select: { id: true } })
    expect(returnRequestTop.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderId: { in: ['o1'] } } })
    )
  })

  it('rejects unauthenticated requests', async () => {
    vi.mocked(getServerUser).mockResolvedValue(null)
    const response = await GET(new NextRequest('http://localhost/api/returns'))
    expect(response.status).toBe(401)
    expect(returnRequestTop.findMany).not.toHaveBeenCalled()
  })
})
