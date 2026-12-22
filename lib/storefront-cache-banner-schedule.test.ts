import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Banner } from '@/lib/banners-server-store'

const { readBannersData, cacheStore } = vi.hoisted(() => ({ readBannersData: vi.fn(), cacheStore: new Map<string, unknown>() }))
vi.mock('server-only', () => ({}))
// Never-expiring cache keyed like unstable_cache: proves the period check runs on the cached list,
// not when the entry is filled.
vi.mock('next/cache', () => ({
  unstable_cache: <A extends unknown[], R>(fn: (...args: A) => Promise<R>, keyParts: string[]) =>
    async (...args: A): Promise<R> => {
      const key = JSON.stringify([keyParts, args])
      if (!cacheStore.has(key)) cacheStore.set(key, await fn(...args))
      return cacheStore.get(key) as R
    },
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/categories-server-store', () => ({ getCategoriesConfigFromStore: vi.fn() }))
vi.mock('@/lib/brands-server-store', () => ({ getBrandsConfigFromStore: vi.fn() }))
vi.mock('@/lib/banners-server-store', () => ({ readBannersData }))
vi.mock('@/lib/locale-config-server-store', () => ({ getLocaleConfig: vi.fn() }))
vi.mock('@/lib/bonus-config-server-store', () => ({ getBonusProgramConfig: vi.fn() }))
vi.mock('@/lib/product-overrides-store', () => ({}))
vi.mock('@/lib/promo-campaigns', () => ({}))

import { getCachedSaleBanners } from '@/lib/storefront-cache'

const banner = (id: string, order: number, extra: Partial<Banner> = {}): Banner => ({
  id, type: 'sale', title: id, subtitle: '', image: '', link: '/catalog', ctaLabel: '', ctaStyle: 'primary',
  bgColor: '', textColor: 'dark', active: true, order, groupId: 'default', placement: 'list', zone: 'sale',
  scrollMode: 'auto', startsAt: null, endsAt: null, createdAt: '', updatedAt: '', ...extra,
})
const ids = (banners: Banner[]) => banners.map((item) => item.id)

beforeEach(() => {
  cacheStore.clear()
  readBannersData.mockReset()
})

describe('storefront banners by display period', () => {
  it('switches scheduled banners on and off by time from a single cached read', async () => {
    readBannersData.mockResolvedValue({ banners: [
      banner('outgoing', 1, { endsAt: '2026-12-24T08:00:00.000Z' }),
      banner('incoming', 2, { startsAt: '2026-12-24T08:00:00.000Z', endsAt: '2026-12-31T22:00:00.000Z' }),
      banner('permanent', 3),
    ] })
    expect(ids(await getCachedSaleBanners(new Date('2026-12-24T07:59:59.999Z')))).toEqual(['outgoing', 'permanent'])
    expect(ids(await getCachedSaleBanners(new Date('2026-12-24T08:00:00.000Z')))).toEqual(['incoming', 'permanent'])
    expect(ids(await getCachedSaleBanners(new Date('2026-12-31T22:00:00.000Z')))).toEqual(['permanent'])
    expect(readBannersData).toHaveBeenCalledTimes(1)
  })

  it('shows overlapping periods together in the stored order', async () => {
    readBannersData.mockResolvedValue({ banners: [
      banner('third', 3, { startsAt: '2026-12-20T00:00:00.000Z' }),
      banner('first', 1, { endsAt: '2027-01-10T00:00:00.000Z' }),
      banner('second', 2, { startsAt: '2026-12-22T00:00:00.000Z', endsAt: '2026-12-28T00:00:00.000Z' }),
    ] })
    expect(ids(await getCachedSaleBanners(new Date('2026-12-25T12:00:00.000Z')))).toEqual(['first', 'second', 'third'])
  })

  it('hides switched-off banners whatever their period and returns nothing when none is on display', async () => {
    readBannersData.mockResolvedValue({ banners: [
      banner('off', 1, { active: false }),
      banner('off-scheduled', 2, { active: false, startsAt: '2026-01-01T00:00:00.000Z' }),
      banner('future', 3, { startsAt: '2027-01-01T00:00:00.000Z' }),
      banner('past', 4, { endsAt: '2026-01-01T00:00:00.000Z' }),
    ] })
    expect(await getCachedSaleBanners(new Date('2026-12-25T12:00:00.000Z'))).toEqual([])
  })

  it('keeps every banner without a period on display, as before scheduling', async () => {
    readBannersData.mockResolvedValue({ banners: [banner('b', 2), banner('a', 1)] })
    expect(ids(await getCachedSaleBanners())).toEqual(['a', 'b'])
  })
})
