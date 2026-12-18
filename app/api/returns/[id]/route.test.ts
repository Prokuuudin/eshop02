import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const current = {
  id: 'r1', orderId: 'o1', email: 'buyer@example.com', status: 'approved',
  items: [{ productId: 'p1', quantity: 2 }],
  createdAt: new Date('2026-01-01'), resolvedAt: null,
}
const tx = {
  $queryRaw: vi.fn(),
  order: { findUnique: vi.fn() },
  returnRequest: { updateMany: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn(), findMany: vi.fn(async () => [] as unknown[]) },
  product: { updateMany: vi.fn() },
}

vi.mock('@/lib/prisma', () => ({
  prisma: {
    returnRequest: { findUnique: vi.fn() },
    order: { findUnique: vi.fn() },
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  },
}))
vi.mock('@/lib/server-auth', () => ({ getServerUser: vi.fn() }))
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: vi.fn() }))

import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/server-auth'
import { appendServerAudit } from '@/lib/server-audit'
import { GET, PATCH } from './route'

describe('PATCH /api/returns/:id stock restoration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getServerUser).mockResolvedValue({ email: 'admin@example.com', platformRole: 'admin' } as never)
    vi.mocked(prisma.returnRequest.findUnique).mockResolvedValue(current as never)
    tx.returnRequest.findUniqueOrThrow.mockResolvedValue(current)
  })

  it('does not restore stock when another request already made the terminal transition', async () => {
    tx.returnRequest.updateMany.mockResolvedValue({ count: 0 })
    const response = await PATCH(
      new NextRequest('http://localhost/api/returns/r1', {
        method: 'PATCH', body: JSON.stringify({ status: 'refunded' }),
      }),
      { params: Promise.resolve({ id: 'r1' }) },
    )
    expect(response.status).toBe(200)
    expect(tx.returnRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'r1', status: { notIn: ['approved', 'refunded'] } },
    }))
    expect(tx.product.updateMany).not.toHaveBeenCalled()
    expect(appendServerAudit).not.toHaveBeenCalled()
  })

  it('restores every valid item and writes one audit in the same transaction', async () => {
    vi.mocked(prisma.returnRequest.findUnique).mockResolvedValue({
      ...current, status: 'pending', items: [
        { productId: 'p1', quantity: 2 },
        { productId: 'p2', quantity: 1 },
      ],
    } as never)
    tx.returnRequest.updateMany.mockResolvedValue({ count: 1 })
    tx.product.updateMany.mockResolvedValue({ count: 1 })
    tx.returnRequest.findUniqueOrThrow.mockResolvedValue({ ...current, status: 'approved' })

    const response = await PATCH(new NextRequest('http://localhost/api/returns/r1', {
      method: 'PATCH', body: JSON.stringify({ status: 'approved' }),
    }), { params: Promise.resolve({ id: 'r1' }) })

    expect(response.status).toBe(200)
    expect(tx.product.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'p1' }, data: { stock: { increment: 2 } },
    })
    expect(tx.product.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'p2' }, data: { stock: { increment: 1 } },
    })
    expect(appendServerAudit).toHaveBeenCalledOnce()
  })

  it('fails the transaction when any returned product no longer exists', async () => {
    vi.mocked(prisma.returnRequest.findUnique).mockResolvedValue({
      ...current, status: 'pending', items: [{ productId: 'missing', quantity: 1 }],
    } as never)
    tx.returnRequest.updateMany.mockResolvedValue({ count: 1 })
    tx.product.updateMany.mockResolvedValue({ count: 0 })

    const response = await PATCH(new NextRequest('http://localhost/api/returns/r1', {
      method: 'PATCH', body: JSON.stringify({ status: 'refunded' }),
    }), { params: Promise.resolve({ id: 'r1' }) })

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'return_stock_restore_failed', productId: 'missing' })
    expect(appendServerAudit).not.toHaveBeenCalled()
  })

  describe('refund amount fixed by the decision', () => {
    const order = { items: [{ id: 'p1', price: 10, quantity: 3 }], discount: 0, delivery: 0, total: 30, paymentStatus: 'paid' }
    const decide = (status: string) => PATCH(new NextRequest('http://localhost/api/returns/r1', {
      method: 'PATCH', body: JSON.stringify({ status }),
    }), { params: Promise.resolve({ id: 'r1' }) })
    beforeEach(() => {
      vi.mocked(prisma.returnRequest.findUnique).mockResolvedValue({ ...current, status: 'pending' } as never)
      tx.order.findUnique.mockResolvedValue(order)
      tx.returnRequest.updateMany.mockResolvedValue({ count: 1 })
      tx.product.updateMany.mockResolvedValue({ count: 1 })
    })

    it('is calculated again from the returns already decided', async () => {
      tx.returnRequest.findMany.mockResolvedValueOnce([{ items: [{ productId: 'p1', quantity: 1 }], refundAmount: 25 }])
      expect((await decide('approved')).status).toBe(200)
      expect(tx.returnRequest.findMany).toHaveBeenCalledWith({
        where: { orderId: 'o1', id: { not: 'r1' }, status: { in: ['approved', 'refunded', 'completed'] } }, select: { items: true, refundAmount: true },
      })
      expect(tx.returnRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'approved', refundAmount: 5 } }))
    })

    it('refuses a rejected request whose units were returned meanwhile', async () => {
      vi.mocked(prisma.returnRequest.findUnique).mockResolvedValue({ ...current, status: 'rejected' } as never)
      tx.returnRequest.findMany.mockResolvedValueOnce([{ items: [{ productId: 'p1', quantity: 2 }], refundAmount: 20 }])
      const response = await decide('approved')
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ error: 'quantity_exceeds_order', productId: 'p1' })
      expect(tx.returnRequest.updateMany).not.toHaveBeenCalled()
      expect(tx.product.updateMany).not.toHaveBeenCalled()
    })

    it('does not touch the amount when an approved return becomes refunded', async () => {
      vi.mocked(prisma.returnRequest.findUnique).mockResolvedValue({ ...current, status: 'approved' } as never)
      tx.returnRequest.updateMany.mockResolvedValue({ count: 0 })
      await decide('refunded')
      expect(tx.order.findUnique).not.toHaveBeenCalled()
    })
  })

  it('hides another customer return on reads', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'other', email: 'other@example.com', platformRole: 'customer' } as never)
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: 'u1' } as never)
    const response = await GET(new NextRequest('http://localhost/api/returns/r1'), { params: Promise.resolve({ id: 'r1' }) })
    expect(response.status).toBe(403)
  })

  it('refuses a caller whose e-mail matches the return but who does not own the order', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'attacker', email: current.email, platformRole: 'customer' } as never)
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: 'u1' } as never)
    const params = { params: Promise.resolve({ id: 'r1' }) }
    expect((await GET(new NextRequest('http://localhost/api/returns/r1'), params)).status).toBe(403)
    const patched = await PATCH(new NextRequest('http://localhost/api/returns/r1', {
      method: 'PATCH', body: JSON.stringify({ comment: 'taken over' }),
    }), params)
    expect(patched.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('refuses everyone but staff when the order has no owner or no longer exists', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: current.email, platformRole: 'customer' } as never)
    const params = { params: Promise.resolve({ id: 'r1' }) }
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: null } as never)
    expect((await GET(new NextRequest('http://localhost/api/returns/r1'), params)).status).toBe(403)
    vi.mocked(prisma.order.findUnique).mockResolvedValue(null as never)
    expect((await GET(new NextRequest('http://localhost/api/returns/r1'), params)).status).toBe(403)
  })

  it('allows customers to change only their comment', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: 'changed-since@example.com', platformRole: 'customer' } as never)
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: 'u1' } as never)
    tx.returnRequest.update.mockResolvedValue({ ...current, comment: 'updated' })
    const response = await PATCH(new NextRequest('http://localhost/api/returns/r1', {
      method: 'PATCH', body: JSON.stringify({ comment: 'updated', status: 'refunded', resolution: 'forged' }),
    }), { params: Promise.resolve({ id: 'r1' }) })
    expect(response.status).toBe(200)
    expect(tx.returnRequest.update).toHaveBeenCalledWith({ where: { id: 'r1' }, data: { comment: 'updated' } })
    expect(tx.product.updateMany).not.toHaveBeenCalled()
  })

  it('rejects a customer mutation containing no allowed fields', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: current.email, platformRole: 'customer' } as never)
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: 'u1' } as never)
    const response = await PATCH(new NextRequest('http://localhost/api/returns/r1', {
      method: 'PATCH', body: JSON.stringify({ status: 'refunded' }),
    }), { params: Promise.resolve({ id: 'r1' }) })
    expect(response.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
