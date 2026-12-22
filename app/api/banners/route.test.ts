import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { readBannersData } = vi.hoisted(() => ({ readBannersData: vi.fn() }))
vi.mock('@/lib/banners-server-store', () => ({ readBannersData }))

import { GET } from './route'

const banner = (id: string, order: number, extra: Record<string, unknown> = {}) => ({
  id, type: 'sale', title: id, link: '/catalog', active: true, order, startsAt: null, endsAt: null, ...extra,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-24T08:00:00.000Z'))
})
afterEach(() => vi.useRealTimers())

describe('public banners API', () => {
  it('lists the same banners the storefront shows at this moment', async () => {
    readBannersData.mockResolvedValue({ banners: [
      banner('started-now', 2, { startsAt: '2026-12-24T08:00:00.000Z' }),
      banner('ended-now', 1, { endsAt: '2026-12-24T08:00:00.000Z' }),
      banner('off', 3, { active: false }),
      banner('permanent', 4),
      banner('image', 5, { type: 'image' }),
    ] })
    const response = await GET(new NextRequest('http://localhost/api/banners?type=sale'))
    const body = await response.json() as { banners: Array<{ id: string }> }
    expect(body.banners.map((item) => item.id)).toEqual(['started-now', 'permanent'])
  })
})
