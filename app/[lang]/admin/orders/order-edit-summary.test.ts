import { describe, expect, it } from 'vitest'
import { willRecalculateCampaigns, willRecalculateGift, willRecalculateSecondItemDiscount } from './order-edit-summary'

const order = (items: unknown[]) => ({ items }) as never
const edit = (id: string, quantity: number) => ({ id, lineKey: id, title: id, price: 10, quantity })

describe('willRecalculateSecondItemDiscount', () => {
  const promoted = [{ id: 'a', quantity: 2, price: 10, promotionId: 'kemon-2nd', promotionDiscount: 5 }]

  it('flags line changes on an order with a second-item split', () => {
    expect(willRecalculateSecondItemDiscount(order(promoted), [edit('a', 1)])).toBe(true)
    expect(willRecalculateSecondItemDiscount(order(promoted), [edit('a', 2), edit('b', 1)])).toBe(true)
  })

  it('tells a gift order from a second-item one, also while nothing is free yet', () => {
    const gift = [{ id: 'a', quantity: 2, price: 10, promotionRules: [{ campaignId: 'g', giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }] }]
    expect(willRecalculateGift(order(gift), [edit('a', 3)])).toBe(true)
    expect(willRecalculateSecondItemDiscount(order(gift), [edit('a', 3)])).toBe(false)
    expect(willRecalculateGift(order(gift), [edit('a', 2)])).toBe(false)
    expect(willRecalculateGift(order(promoted), [edit('a', 1)])).toBe(false)
  })

  it('tells an order with several campaigns from both', () => {
    const several = [{ id: 'a', quantity: 2, price: 10, promotionDiscount: 5, promotionTerms: [{ type: 'percent', campaignId: 'p', percent: 25, minOrderAmount: 0 }] }]
    expect(willRecalculateCampaigns(order(several), [edit('a', 3)])).toBe(true)
    expect(willRecalculateCampaigns(order(several), [edit('a', 2)])).toBe(false)
    expect(willRecalculateSecondItemDiscount(order(several), [edit('a', 3)])).toBe(false)
    expect(willRecalculateCampaigns(order(promoted), [edit('a', 1)])).toBe(false)
  })

  it('stays quiet for unchanged lines and for orders without a split', () => {
    expect(willRecalculateSecondItemDiscount(order(promoted), [edit('a', 2)])).toBe(false)
    expect(willRecalculateSecondItemDiscount(order([{ id: 'a', quantity: 2, price: 10 }]), [edit('a', 1)])).toBe(false)
  })
})
