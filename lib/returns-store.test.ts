import { describe, it, expect, vi, beforeEach } from 'vitest'
import { previewReturnRefund, useReturnsStore, type ReturnRequest } from './returns-store'

const draft: ReturnRequest = {
  id: 'local-temp',
  orderId: 'order_1',
  createdAt: new Date(),
  status: 'pending',
  reason: 'defective',
  comment: 'broken on arrival',
  items: [{ productId: 'p1', title: 'Shampoo', quantity: 1, price: 10 }],
  refundAmount: 10,
  firstName: 'Ivan',
  lastName: 'Ivanov',
  email: 'a@b.com',
  phone: '+371',
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
  useReturnsStore.setState({ returns: [] })
})

describe('refund amount', () => {
  it('is asked from the server for the chosen lines without creating a request', async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: true, status: 200, json: async () => ({ refundAmount: 2 }) } as Response)
    await expect(previewReturnRefund('order_1', [{ productId: 'p1', lineKey: 'p1::Size=S', quantity: 1 }])).resolves.toEqual({ ok: true, refundAmount: 2 })
    const [url, init] = vi.mocked(fetch).mock.calls[0]
    expect(url).toBe('/api/returns')
    expect(JSON.parse(String(init?.body))).toEqual({ orderId: 'order_1', reason: 'other', items: [{ productId: 'p1', lineKey: 'p1::Size=S', quantity: 1 }], preview: true })
  })

  it('tells when it is only an estimate or no money is due', async () => {
    const answer = { refundAmount: 0, preliminary: true, blocked: 'order_not_paid' }
    vi.mocked(fetch).mockResolvedValue({ ok: true, status: 200, json: async () => answer } as Response)
    await expect(previewReturnRefund('order_1', [])).resolves.toEqual({ ok: true, ...answer })
  })

  it('reports why it is not known', async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'quantity_exceeds_order' }) } as Response)
    await expect(previewReturnRefund('order_1', [])).resolves.toEqual({ ok: false, error: 'quantity_exceeds_order' })
  })

  it('of a created request is the one the server calculated', async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: true, status: 201, json: async () => ({ returnId: 'srv_1', refundAmount: 2 }) } as Response)
    await useReturnsStore.getState().addReturn({ ...draft, items: [{ ...draft.items[0], lineKey: 'p1::Size=S' }] })
    expect(useReturnsStore.getState().returns[0]).toMatchObject({ id: 'srv_1', refundAmount: 2 })
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).items).toEqual([{ productId: 'p1', lineKey: 'p1::Size=S', quantity: 1 }])
  })
})

describe('addReturn', () => {
  it('keeps the request and resolves ok when the server accepts it', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ returnId: 'srv_1' }),
    } as Response)

    const res = await useReturnsStore.getState().addReturn(draft)

    expect(res.ok).toBe(true)
    expect(useReturnsStore.getState().returns).toHaveLength(1)
  })

  it('rolls back the optimistic entry and reports the server error code on rejection', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'quantity_exceeds_order' }),
    } as Response)

    const res = await useReturnsStore.getState().addReturn(draft)

    expect(res.ok).toBe(false)
    expect(res.error).toBe('quantity_exceeds_order')
    expect(useReturnsStore.getState().returns).toHaveLength(0)
  })

  it('rolls back on a network error', async () => {
    vi.mocked(fetch).mockRejectedValue(new Error('network down'))

    const res = await useReturnsStore.getState().addReturn(draft)

    expect(res.ok).toBe(false)
    expect(useReturnsStore.getState().returns).toHaveLength(0)
  })
})

describe('setReturnStatus', () => {
  it('rolls back the optimistic status when the server rejects the update', async () => {
    useReturnsStore.setState({ returns: [draft] })
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'server_error' }),
    } as Response)

    const result = await useReturnsStore.getState().setReturnStatus(draft.id, 'approved')

    expect(result).toEqual({ ok: false, error: 'server_error' })
    expect(useReturnsStore.getState().returns[0].status).toBe('pending')
  })

  it('sends the amount staff confirmed with its reason and keeps the final one', async () => {
    useReturnsStore.setState({ returns: [{ ...draft, refundPreliminary: true }] })
    vi.mocked(fetch).mockResolvedValue({
      ok: true, json: async () => ({ return: { ...draft, createdAt: '2026-01-01', status: 'approved', refundAmount: 8 } }),
    } as Response)
    const decision = { confirmedRefundAmount: 8, reason: 'Without the discount' }
    await expect(useReturnsStore.getState().setReturnStatus(draft.id, 'approved', undefined, decision)).resolves.toEqual({ ok: true })
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toMatchObject({ status: 'approved', ...decision })
    expect(useReturnsStore.getState().returns[0]).toMatchObject({ status: 'approved', refundAmount: 8 })
    expect(useReturnsStore.getState().returns[0].refundPreliminary).toBeUndefined()
  })

  it('passes on what can be refunded when the server refuses, and keeps an estimate an estimate', async () => {
    useReturnsStore.setState({ returns: [{ ...draft, refundPreliminary: true }] })
    const refund = { ok: true, refundAmount: 4 }
    vi.mocked(fetch).mockResolvedValue({ ok: false, json: async () => ({ error: 'refund_amount_changed', refund }) } as Response)
    await expect(useReturnsStore.getState().setReturnStatus(draft.id, 'approved')).resolves.toEqual({ ok: false, error: 'refund_amount_changed', refund })
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ return: { ...draft, createdAt: '2026-01-01', status: 'rejected' } }) } as Response)
    await useReturnsStore.getState().setReturnStatus(draft.id, 'rejected')
    expect(useReturnsStore.getState().returns[0]).toMatchObject({ status: 'rejected', refundPreliminary: true })
  })
})
