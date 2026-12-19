import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const stored = {
  id: 'r1', orderId: 'o1', email: 'buyer@example.com', status: 'pending', refundAmount: 0,
  items: [{ productId: 'p1', quantity: 2 }],
  createdAt: new Date('2026-01-01'), resolvedAt: null, resolution: null, comment: null,
}
const ORDER = { items: [{ id: 'p1', price: 10, quantity: 3 }], discount: 0, delivery: 0, total: 30, paymentStatus: 'paid' }
const tx = {
  $queryRaw: vi.fn(),
  order: { findUnique: vi.fn() },
  returnRequest: { findUniqueOrThrow: vi.fn(), update: vi.fn(), findMany: vi.fn() },
  product: { updateMany: vi.fn() },
  auditLog: { findFirst: vi.fn() },
}

vi.mock('@/lib/prisma', () => ({
  prisma: {
    returnRequest: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
    order: { findUnique: vi.fn() },
    auditLog: { findFirst: vi.fn(async () => null) },
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  },
}))
vi.mock('@/lib/server-auth', () => ({ getServerUser: vi.fn() }))
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: vi.fn() }))

import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/server-auth'
import { appendServerAudit } from '@/lib/server-audit'
import { GET, PATCH } from './route'

describe('PATCH /api/returns/:id decisions', () => {
  const params = { params: Promise.resolve({ id: 'r1' }) }
  const patch = async (body: object) => {
    const response = await PATCH(new NextRequest('http://localhost/api/returns/r1', { method: 'PATCH', body: JSON.stringify(body) }), params)
    return { status: response.status, body: await response.json() }
  }
  const given = (ret: object = {}, order: object | null = {}, others: object[] = []) => {
    const row = { ...stored, ...ret }
    vi.mocked(prisma.returnRequest.findUnique).mockResolvedValue(row as never)
    tx.returnRequest.findUniqueOrThrow.mockResolvedValue(row)
    tx.returnRequest.update.mockImplementation(async ({ data }: { data: object }) => ({ ...row, ...data }))
    tx.returnRequest.findMany.mockResolvedValue(others)
    tx.order.findUnique.mockResolvedValue(order && { ...ORDER, ...order })
  }
  const saved = () => tx.returnRequest.update.mock.calls.at(-1)?.[0].data
  const audits = () => vi.mocked(appendServerAudit).mock.calls.map((call) => call[3])
  const untouched = () => {
    expect(tx.returnRequest.update).not.toHaveBeenCalled()
    expect(tx.product.updateMany).not.toHaveBeenCalled()
    expect(appendServerAudit).not.toHaveBeenCalled()
  }
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getServerUser).mockResolvedValue({ email: 'admin@example.com', platformRole: 'admin' } as never)
    tx.product.updateMany.mockResolvedValue({ count: 1 })
    tx.auditLog.findFirst.mockResolvedValue(null)
    given()
  })

  describe('stock', () => {
    it('restores every item once and writes the audit in the same transaction', async () => {
      given({ items: [{ productId: 'p1', quantity: 2 }, { productId: 'p2', quantity: 1 }] }, { items: [...ORDER.items, { id: 'p2', price: 1, quantity: 1 }], total: 31 })
      expect((await patch({ status: 'approved' })).status).toBe(200)
      expect(tx.product.updateMany.mock.calls.map(([call]) => call)).toEqual([
        { where: { id: 'p1' }, data: { stock: { increment: 2 } } }, { where: { id: 'p2' }, data: { stock: { increment: 1 } } },
      ])
      expect(audits().map(({ action }) => action)).toEqual(['return.admin_updated'])
    })

    it('does nothing when the same decision arrives again', async () => {
      given({ status: 'approved', refundAmount: 20 })
      expect((await patch({ status: 'approved' })).status).toBe(200)
      untouched()
    })

    it('refunds an approved return without adding the goods again', async () => {
      given({ status: 'approved', refundAmount: 20 })
      expect((await patch({ status: 'refunded' })).body.return).toMatchObject({ status: 'refunded', refundAmount: 20 })
      expect(tx.product.updateMany).not.toHaveBeenCalled()
    })

    it('fails the transaction when a returned product no longer exists', async () => {
      tx.product.updateMany.mockResolvedValue({ count: 0 })
      expect(await patch({ status: 'refunded' })).toEqual({ status: 409, body: { error: 'return_stock_restore_failed', productId: 'p1' } })
      expect(appendServerAudit).not.toHaveBeenCalled()
    })
  })

  describe('amount', () => {
    it('is calculated again from the returns already decided, under the order lock', async () => {
      given({ items: [{ productId: 'p1', quantity: 1 }], refundAmount: 99 }, {}, [{ items: [{ productId: 'p1', quantity: 2 }], refundAmount: 20 }])
      expect((await patch({ status: 'approved' })).status).toBe(200)
      expect(saved()).toEqual({ status: 'approved', refundAmount: 10 })
      expect(String(tx.$queryRaw.mock.calls[0][0])).toContain('"Order"')
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.returnRequest.findMany.mock.invocationCallOrder[0])
    })

    it('refuses a rejected request whose units were returned meanwhile', async () => {
      given({ status: 'rejected' }, {}, [{ items: [{ productId: 'p1', quantity: 2 }], refundAmount: 20 }])
      expect(await patch({ status: 'approved' })).toEqual({ status: 409, body: { error: 'quantity_exceeds_order', productId: 'p1' } })
      untouched()
    })

    it('that staff saw must still be the current one', async () => {
      expect(await patch({ status: 'approved', confirmedRefundAmount: 15 })).toMatchObject({ status: 409, body: { error: 'refund_amount_changed', refund: { refundAmount: 20 } } })
      untouched()
      expect((await patch({ status: 'approved', confirmedRefundAmount: 20 })).status).toBe(200)
    })

    it('promised by an older release is replaced only with a confirmation', async () => {
      const order = { items: [{ ...ORDER.items[0], promotionDiscount: 15 }], discount: 15, total: 15 }
      given({ status: 'approved', refundAmount: 20 }, order)
      expect(await patch({ status: 'refunded' })).toMatchObject({ status: 409, body: { error: 'refund_amount_changed', refund: { refundAmount: 10 } } })
      untouched()
      expect((await patch({ status: 'refunded', confirmedRefundAmount: 10 })).body.return.refundAmount).toBe(10)
      expect(audits()[0]).toMatchObject({ action: 'return.refund_confirmed', before: { refundAmount: 20, calculatedAmount: 10 }, after: { refundAmount: 10 } })
    })
  })

  describe('an old order with VAT on top', () => {
    const order = { total: 36.3 }

    it('needs a confirmation, up to what was really paid', async () => {
      given({ items: [{ productId: 'p1', quantity: 3 }] }, order)
      expect(await patch({ status: 'refunded' })).toMatchObject({
        status: 409, body: { error: 'refund_confirmation_required', refund: { refundAmount: 30, preliminary: true, preliminaryReason: 'paid_above_goods', remaining: 36.3 } },
      })
      expect((await patch({ status: 'refunded', confirmedRefundAmount: 36.3 })).body.error).toBe('refund_reason_required')
      expect((await patch({ status: 'refunded', confirmedRefundAmount: 36.31, reason: 'Payment with VAT' })).body.error).toBe('refund_exceeds_remaining')
      untouched()
      expect((await patch({ status: 'refunded', confirmedRefundAmount: 36.3, reason: 'Payment with VAT' })).body.return.refundAmount).toBe(36.3)
      expect(audits()[0]).toMatchObject({ action: 'return.refund_confirmed', before: { calculatedAmount: 30, preliminary: true }, after: { refundAmount: 36.3 } })
    })
  })

  describe('an order without a discount split', () => {
    const order = { discount: 6, total: 24 }

    it('needs the final amount confirmed first', async () => {
      given({}, order)
      expect(await patch({ status: 'approved' })).toMatchObject({
        status: 409, body: { error: 'refund_confirmation_required', refund: { refundAmount: 16, preliminary: true, paid: 24, remaining: 24 } },
      })
      untouched()
    })

    it('takes the confirmed estimate, and another amount only with a reason', async () => {
      given({}, order)
      expect((await patch({ status: 'approved', confirmedRefundAmount: 16 })).status).toBe(200)
      tx.returnRequest.update.mockClear()
      expect(await patch({ status: 'approved', confirmedRefundAmount: 20, reason: 'short' })).toMatchObject({ status: 400, body: { error: 'refund_reason_required' } })
      expect(tx.returnRequest.update).not.toHaveBeenCalled()
      vi.mocked(appendServerAudit).mockClear()
      expect((await patch({ status: 'approved', confirmedRefundAmount: 20, reason: 'These units had no discount' })).status).toBe(200)
      expect(saved()).toEqual({ status: 'approved', refundAmount: 20 })
      expect(audits()[0]).toMatchObject({
        action: 'return.refund_confirmed', entityId: 'r1', reason: 'These units had no discount',
        before: { calculatedAmount: 16, preliminary: true, paid: 24, refundedBefore: 0, remaining: 24 }, after: { refundAmount: 20, status: 'approved' },
      })
    })

    it.each([[24.01, 409, 'refund_exceeds_remaining'], [10.005, 400, 'invalid_refund_amount'], [-1, 400, 'invalid_decision'], ['20', 400, 'invalid_decision']])(
      'refuses %s', async (confirmedRefundAmount, status, error) => {
        given({}, order)
        expect(await patch({ status: 'approved', confirmedRefundAmount, reason: 'A long enough reason' })).toMatchObject({ status, body: { error } })
        untouched()
      })

    it('counts earlier refunds in what is left', async () => {
      given({ items: [{ productId: 'p1', quantity: 1 }] }, order, [{ items: [{ productId: 'p1', quantity: 2 }], refundAmount: 20 }])
      expect(await patch({ status: 'approved', confirmedRefundAmount: 5, reason: 'A long enough reason' })).toMatchObject({ status: 409, body: { error: 'refund_exceeds_remaining', refund: { remaining: 4 } } })
    })

    it('asks again before the money leaves when nobody confirmed the approved amount', async () => {
      given({ status: 'approved', refundAmount: 20 }, order)
      expect((await patch({ status: 'refunded' })).body.error).toBe('refund_confirmation_required')
      tx.auditLog.findFirst.mockResolvedValue({ after: { refundAmount: 20 } })
      expect((await patch({ status: 'refunded' })).body.return.refundAmount).toBe(20)
    })

    it('lets staff settle the amount of an approved return before any money moves', async () => {
      given({ status: 'approved', refundAmount: 20 }, order)
      expect((await patch({ status: 'approved', confirmedRefundAmount: 16 })).body.return).toMatchObject({ status: 'approved', refundAmount: 16 })
      expect(audits()[0]).toMatchObject({ action: 'return.refund_confirmed', before: { refundAmount: 20 }, after: { refundAmount: 16 } })
      expect(tx.product.updateMany).not.toHaveBeenCalled()

      // The same confirmation again changes nothing.
      tx.returnRequest.update.mockClear()
      vi.mocked(appendServerAudit).mockClear()
      given({ status: 'approved', refundAmount: 16 }, order)
      tx.auditLog.findFirst.mockResolvedValue({ after: { refundAmount: 16 } })
      expect((await patch({ status: 'approved', confirmedRefundAmount: 16 })).status).toBe(200)
      untouched()
    })
  })

  describe('payment', () => {
    it.each([['unpaid', 'order_not_paid'], ['pending', 'order_not_paid'], ['refunded', 'order_refunded']])('allows no money for an order that is %s', async (paymentStatus, blocked) => {
      given({}, { paymentStatus })
      for (const status of ['approved', 'refunded', 'completed']) {
        expect(await patch({ status })).toMatchObject({ status: 409, body: { error: 'refund_blocked', refund: { blocked, refundAmount: 0 } } })
      }
      expect((await patch({ status: 'refunded', withoutRefund: true })).status).toBe(409)
      untouched()
    })

    it('still takes the goods back, without money', async () => {
      given({ refundAmount: 20 }, { paymentStatus: 'unpaid' })
      expect((await patch({ status: 'approved', withoutRefund: true })).body.return).toMatchObject({ status: 'approved', refundAmount: 0 })
      expect(tx.product.updateMany).toHaveBeenCalledOnce()
      expect(audits()[0]).toMatchObject({ action: 'return.refund_confirmed', after: { refundAmount: 0, withoutRefund: true, blocked: 'order_not_paid' } })
    })

    it('refunds an accepted return once the order is paid', async () => {
      given({ status: 'approved', refundAmount: 0 })
      expect((await patch({ status: 'refunded' })).body.return).toMatchObject({ status: 'refunded', refundAmount: 20 })
      expect(tx.product.updateMany).not.toHaveBeenCalled()
    })

    it('stops an approved refund when the whole order was refunded meanwhile', async () => {
      given({ status: 'approved', refundAmount: 20 }, { paymentStatus: 'refunded' })
      expect((await patch({ status: 'refunded' })).body.error).toBe('refund_blocked')
      expect((await patch({ status: 'completed', withoutRefund: true })).body.return).toMatchObject({ status: 'completed', refundAmount: 0 })
    })

    it('is blocked after an overpaid earlier return, and when the order is gone', async () => {
      given({ items: [{ productId: 'p1', quantity: 1 }] }, {}, [{ items: [{ productId: 'p1', quantity: 1 }], refundAmount: 25 }])
      expect((await patch({ status: 'approved' })).body).toMatchObject({ error: 'refund_blocked', refund: { blocked: 'over_refunded', refundedBefore: 25 } })
      given({}, null)
      expect((await patch({ status: 'approved' })).body).toMatchObject({ error: 'refund_blocked', refund: { blocked: 'order_not_found' } })
    })

    it('does not report money as refunded when there is none', async () => {
      given({}, { items: [{ id: 'p1', price: 0, quantity: 3 }], total: 0 })
      expect((await patch({ status: 'refunded' })).body.error).toBe('nothing_to_refund')
      expect((await patch({ status: 'completed' })).status).toBe(200)
    })
  })

  it.each([['refunded', 'rejected'], ['refunded', 'approved'], ['completed', 'pending'], ['completed', 'approved']])('never reopens a return: %s → %s', async (from, to) => {
    given({ status: from, refundAmount: 20 })
    expect(await patch({ status: to })).toEqual({ status: 409, body: { error: 'return_closed', status: from } })
    untouched()
  })

  it('rejects an unknown status', async () => {
    expect((await patch({ status: 'paid-out' })).body).toEqual({ error: 'invalid_status' })
    untouched()
  })

  it('shows staff what can be refunded, and not the customer', async () => {
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ ...ORDER, userId: 'u1', discount: 6, total: 24 } as never)
    const read = async () => (await GET(new NextRequest('http://localhost/api/returns/r1'), params)).json()
    expect((await read()).refund).toMatchObject({ refundAmount: 16, preliminary: true, remaining: 24 })
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: 'buyer@example.com', platformRole: 'customer' } as never)
    expect(await read()).not.toHaveProperty('refund')
  })
})

describe('access to /api/returns/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.returnRequest.findUnique).mockResolvedValue(stored as never)
  })

  it('hides another customer return on reads', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'other', email: 'other@example.com', platformRole: 'customer' } as never)
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: 'u1' } as never)
    const response = await GET(new NextRequest('http://localhost/api/returns/r1'), { params: Promise.resolve({ id: 'r1' }) })
    expect(response.status).toBe(403)
  })

  it('refuses a caller whose e-mail matches the return but who does not own the order', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'attacker', email: stored.email, platformRole: 'customer' } as never)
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
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: stored.email, platformRole: 'customer' } as never)
    const params = { params: Promise.resolve({ id: 'r1' }) }
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: null } as never)
    expect((await GET(new NextRequest('http://localhost/api/returns/r1'), params)).status).toBe(403)
    vi.mocked(prisma.order.findUnique).mockResolvedValue(null as never)
    expect((await GET(new NextRequest('http://localhost/api/returns/r1'), params)).status).toBe(403)
  })

  it('allows customers to change only their comment', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: 'changed-since@example.com', platformRole: 'customer' } as never)
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: 'u1' } as never)
    tx.returnRequest.update.mockResolvedValue({ ...stored, comment: 'updated' })
    const response = await PATCH(new NextRequest('http://localhost/api/returns/r1', {
      method: 'PATCH', body: JSON.stringify({ comment: 'updated', status: 'refunded', resolution: 'forged' }),
    }), { params: Promise.resolve({ id: 'r1' }) })
    expect(response.status).toBe(200)
    expect(tx.returnRequest.update).toHaveBeenCalledWith({ where: { id: 'r1' }, data: { comment: 'updated' } })
    expect(tx.product.updateMany).not.toHaveBeenCalled()
  })

  it('rejects a customer mutation containing no allowed fields', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: stored.email, platformRole: 'customer' } as never)
    vi.mocked(prisma.order.findUnique).mockResolvedValue({ userId: 'u1' } as never)
    const response = await PATCH(new NextRequest('http://localhost/api/returns/r1', {
      method: 'PATCH', body: JSON.stringify({ status: 'refunded' }),
    }), { params: Promise.resolve({ id: 'r1' }) })
    expect(response.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
