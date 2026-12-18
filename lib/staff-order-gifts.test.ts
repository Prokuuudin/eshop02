import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
const { resolveLineItems } = vi.hoisted(() => ({ resolveLineItems: vi.fn() }))
vi.mock('@/lib/server-pricing', () => ({ resolveLineItems }))

import { evaluateStaffOrderGifts } from './staff-order-gifts'

const campaign = {
  id: 'g', name: '2+1', type: 'buy_x_get_y', active: true, startDate: '2020-01-01', endDate: '', giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1,
  targetBrands: ['Kallos'], targetCategories: [], targetSubcategories: [], minOrderAmount: 0, createdAt: '',
}
const db = { keyValueSetting: { findUnique: vi.fn(async () => ({ value: [campaign] })) } } as never

describe('evaluateStaffOrderGifts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resolveLineItems.mockImplementation(async (items: Array<{ id: string; quantity: number }>) =>
      items.map(({ id, quantity }) => ({ id, quantity, price: 10, brand: 'Kallos', bonusRate: 0, fromCatalog: true })))
  })
  afterEach(() => { vi.unstubAllEnvs() })

  it('uses the prices typed by staff, not the catalogue ones', async () => {
    vi.stubEnv('BUY_X_GET_Y_ENABLED', 'true')
    expect(await evaluateStaffOrderGifts([{ id: 'a', quantity: 3, unitPrice: 4 }], db)).toMatchObject({ discount: 4, lineDiscounts: [{ index: 0, discountedUnits: 1, discount: 4 }] })
  })

  it('reads nothing while the switch is off', async () => {
    vi.stubEnv('BUY_X_GET_Y_ENABLED', 'false')
    expect(await evaluateStaffOrderGifts([{ id: 'a', quantity: 3, unitPrice: 4 }], db)).toEqual({ discount: 0, eligibleAmount: 0, freeShipping: false })
    expect(resolveLineItems).not.toHaveBeenCalled()
  })
})
