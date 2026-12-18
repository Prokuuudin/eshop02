import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission: vi.fn() }))
vi.mock('@/lib/staff-order-gifts', () => ({ evaluateStaffOrderGifts: vi.fn() }))

import { requireAdminPermission } from '@/lib/server-auth'
import { evaluateStaffOrderGifts } from '@/lib/staff-order-gifts'
import { POST } from './route'

const permission = vi.mocked(requireAdminPermission)
const evaluate = vi.mocked(evaluateStaffOrderGifts)
const post = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/orders/gift-preview', { method: 'POST', body: JSON.stringify(body) }))
const items = [{ id: 'a', quantity: 3, unitPrice: 10 }]

beforeEach(() => {
  vi.clearAllMocks()
  permission.mockResolvedValue({ id: 'staff' } as never)
  evaluate.mockResolvedValue({ discount: 10, eligibleAmount: 30, freeShipping: false })
})

describe('POST /api/admin/orders/gift-preview', () => {
  it('needs the permission to edit orders', async () => {
    permission.mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }) as never)
    expect((await post({ items })).status).toBe(403)
    expect(permission).toHaveBeenCalledWith('orders.update')
    expect(evaluate).not.toHaveBeenCalled()
  })

  it('returns the free units calculated at the typed prices', async () => {
    const response = await post({ items })
    expect(await response.json()).toMatchObject({ discount: 10 })
    expect(evaluate.mock.calls[0][0]).toMatchObject(items)
  })

  it('rejects malformed items', async () => {
    for (const body of [null, {}, { items: [] }, { items: [{ id: 'a', quantity: 0, unitPrice: 10 }] }]) expect((await post(body)).status).toBe(400)
    expect(evaluate).not.toHaveBeenCalled()
  })

  it('does not expose the reason of a failure', async () => {
    evaluate.mockRejectedValue(new Error('connection string'))
    const response = await post({ items })
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'server_error' })
  })
})
