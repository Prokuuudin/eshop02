import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
import { copyCampaignSplit, withCampaignSplit } from './orders-data-mapping'
import type { ServerOrderItem } from './orders-data-types'

const item: ServerOrderItem = { id: 'a', title: 'A', brand: 'X', image: '', category: 'hair', price: 10, rating: 0, stock: 1, quantity: 5 }
const rule = { campaignId: 'g', giftMechanic: 'cheapest' as const, buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }
const term = { type: 'percent' as const, campaignId: 'p', percent: 20, minOrderAmount: 0 }

describe('withCampaignSplit', () => {
  it('keeps the fields of an order with one kind of campaign as they were', () => {
    const second = withCampaignSplit(item, 0, { lineDiscounts: [{ index: 0, campaignId: 's', discountedUnits: 2, discount: 10 }] })
    expect(second).toEqual({ ...item, promotionDiscount: 10, promotionDiscountedUnits: 2, promotionId: 's' })
    expect(withCampaignSplit(item, 0, { discountShares: [4.5] })).toEqual({ ...item, promotionDiscount: 4.5 })
    expect(withCampaignSplit(item, 1, { lineDiscounts: [{ index: 0, campaignId: 's', discountedUnits: 2, discount: 10 }] })).toEqual(item)
  })

  it('stores every campaign of a line next to the total of the line', () => {
    const line = withCampaignSplit(item, 0, {
      lineDiscounts: [{ index: 0, campaignId: 'g', discountedUnits: 1, discount: 10 }, { index: 0, campaignId: 'p', discountedUnits: 2, discount: 4 }],
      giftRules: [{ index: 0, rules: [rule] }], lineTerms: [{ index: 0, terms: [term] }],
    })
    expect(line).toEqual({
      ...item, promotionDiscount: 14, promotionRules: [rule], promotionTerms: [term],
      promotions: [{ campaignId: 'g', units: 1, discount: 10 }, { campaignId: 'p', units: 2, discount: 4 }],
    })
    expect(copyCampaignSplit(item, line)).toEqual(line)
    expect(copyCampaignSplit(item, item)).toEqual(item)
  })

  it('adds up two gift campaigns on one line without a rounding tail', () => {
    const line = withCampaignSplit({ ...item, price: 0.1 }, 0, {
      lineDiscounts: [{ index: 0, campaignId: 'g', discountedUnits: 1, discount: 0.1 }, { index: 0, campaignId: 'h', discountedUnits: 1, discount: 0.2 }],
      giftRules: [{ index: 0, rules: [rule, { ...rule, campaignId: 'h' }] }], lineTerms: [],
    })
    expect(line).toMatchObject({ promotionDiscount: 0.3, promotionDiscountedUnits: 2, promotionId: 'g', promotions: [{ campaignId: 'g' }, { campaignId: 'h' }] })
  })

  it('does not name one campaign for an order with several kinds', () => {
    // An older release would recalculate such an order from that campaign alone.
    const line = withCampaignSplit(item, 1, {
      lineDiscounts: [{ index: 0, campaignId: 'p', discountedUnits: 1, discount: 2 }, { index: 1, campaignId: 's', discountedUnits: 1, discount: 5 }],
      lineTerms: [{ index: 0, terms: [term] }],
    })
    expect(line).toEqual({ ...item, promotionDiscount: 5, promotions: [{ campaignId: 's', units: 1, discount: 5 }] })
  })
})
