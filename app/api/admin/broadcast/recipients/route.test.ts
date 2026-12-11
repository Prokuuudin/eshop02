import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))
vi.mock('@/lib/server-auth', () => ({ requireAdmin: vi.fn() }))
// The SQL of the audience is covered on a real database (tests/integration/broadcast-audience-postgres).
vi.mock('@/lib/admin/broadcast-audience', () => ({
  BROADCAST_LISTS: ['marketing_all', 'subscribers_no_account'],
  getBroadcastRecipients: vi.fn(),
  getBroadcastAudienceCount: vi.fn(),
}))

import { requireAdmin } from '@/lib/server-auth'
import { getBroadcastAudienceCount, getBroadcastRecipients } from '@/lib/admin/broadcast-audience'
import { GET } from './route'

const get = (query = '') => GET(new NextRequest(`https://shop.test/api/admin/broadcast/recipients${query}`))
const person = (i: number, hasAccount = true) => ({ email: `p${i}@example.com`, firstName: 'Synthetic', lastName: `P${i}`, hasAccount })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireAdmin).mockResolvedValue({ id: 'admin' } as never)
  vi.mocked(getBroadcastRecipients).mockResolvedValue([person(1), person(2, false)])
  vi.mocked(getBroadcastAudienceCount).mockResolvedValue({ candidates: 3, noBasis: 0, optedOut: 1, undeliverable: 0, eligible: 2 })
})

describe('GET /api/admin/broadcast/recipients', () => {
  it('requires the same admin authorization as the send, before reading anything', async () => {
    vi.mocked(requireAdmin).mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    const res = await get()
    expect(res.status).toBe(403)
    expect(getBroadcastRecipients).not.toHaveBeenCalled()
  })

  it('lists the eligible recipients of «all subscribers» by the server rules, subscribers without an account included', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(await res.json()).toEqual({ list: 'marketing_all', recipients: [person(1), person(2, false)], eligible: 2, truncated: false, max: 500 })
    expect(getBroadcastRecipients).toHaveBeenCalledWith({ list: 'marketing_all' }, 2001)
    expect(getBroadcastAudienceCount).toHaveBeenCalledWith({ list: 'marketing_all' })
  })

  it('reports a cut list instead of cutting it silently', async () => {
    vi.mocked(getBroadcastRecipients).mockResolvedValue(Array.from({ length: 2001 }, (_, i) => person(i)))
    vi.mocked(getBroadcastAudienceCount).mockResolvedValue({ candidates: 2500, noBasis: 0, optedOut: 0, undeliverable: 0, eligible: 2500 })
    const json = await (await get()).json()
    expect(json.recipients).toHaveLength(2000)
    expect(json).toMatchObject({ eligible: 2500, truncated: true })
  })

  it('rejects an unknown list', async () => {
    const res = await get('?list=everyone')
    expect(res.status).toBe(400)
    expect(getBroadcastRecipients).not.toHaveBeenCalled()
  })
})
