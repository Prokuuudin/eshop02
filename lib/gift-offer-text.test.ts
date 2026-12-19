import { describe, expect, it } from 'vitest'
import { giftBadge, giftHintText, giftLine, giftTerms, giftUnitsOf, giftUnitsText } from './gift-offer-text'

const cheapest = { giftMechanic: 'cheapest' as const, buyQuantity: 2, getQuantity: 1 }
const same = { giftMechanic: 'same_product' as const, buyQuantity: 5, getQuantity: 2 }

describe('gift offer texts', () => {
  it('names the offer by its quantities', () => {
    expect(giftBadge(cheapest)).toBe('2+1')
    expect(giftBadge(same)).toBe('5+2')
  })

  it('tells how many units the buyer needs in every language', () => {
    expect(giftTerms(cheapest, 'ru')).toBe('При покупке 3 шт. товаров акции 1 шт. с самой низкой ценой — бесплатно')
    expect(giftTerms(cheapest, 'en')).toBe('Buy 3 items of this offer, get 1 with the lowest price free')
    expect(giftTerms(cheapest, 'lv')).toBe('Pērkot 3 gab. akcijas preču, 1 gab. ar zemāko cenu — bez maksas')
    expect(giftTerms(same, 'ru')).toBe('При покупке 7 шт. этого товара 2 шт. — бесплатно')
    expect(giftTerms(same, 'en')).toBe('Buy 7 pcs of this product, get 2 of them free')
    expect(giftTerms(same, 'lv')).toBe('Pērkot 7 gab. šīs preces, 2 gab. — bez maksas')
  })

  it('tells how many units are missing for the next gift', () => {
    expect(giftHintText({ ...cheapest, campaignId: 'g', missingUnits: 2 }, 'ru')).toBe('Акция 2+1: добавьте ещё 2 шт. товаров акции — 1 шт. будет бесплатно')
    expect(giftHintText({ ...cheapest, campaignId: 'g', name: 'Лето', missingUnits: 2 }, 'en')).toBe('Offer 2+1 (Лето): add 2 more items of this offer to get 1 free')
    expect(giftHintText({ ...same, campaignId: 'g', missingUnits: 1, index: 0 }, 'lv')).toBe('Akcija 5+2: pievienojiet vēl 1 gab. šīs preces — 2 gab. būs bez maksas')
  })

  it('marks free units', () => {
    expect([giftUnitsText(1, 'ru'), giftUnitsText(1, 'en'), giftUnitsText(2, 'en'), giftUnitsText(1, 'lv')]).toEqual(['1 шт. бесплатно', '1 pc free', '2 pcs free', '1 gab. bez maksas'])
  })
})

describe('gift units of a line', () => {
  const rule = { campaignId: 'g', ...cheapest, maxApplications: null, minOrderAmount: 0 }

  it('reads an order line, leaving second-item discounts alone', () => {
    expect(giftUnitsOf({ promotionRules: [rule], promotionDiscountedUnits: 1, promotionDiscount: 8 })).toEqual({ units: 1, discount: 8 })
    expect(giftUnitsOf({ promotionRules: [rule] })).toBeNull()
    expect(giftUnitsOf({ promotionDiscountedUnits: 1, promotionDiscount: 4 })).toBeNull()
  })

  it('counts only the gift part of a line with several campaigns', () => {
    const promotions = [{ campaignId: 'g', units: 1, discount: 8 }, { campaignId: 'sale', units: 2, discount: 3.2 }, { campaignId: 'h', units: 1, discount: 8 }]
    expect(giftUnitsOf({ promotionRules: [rule, { ...rule, campaignId: 'h' }], promotions, promotionDiscount: 19.2 })).toEqual({ units: 2, discount: 16 })
    expect(giftUnitsOf({ promotionRules: [rule], promotions: promotions.slice(1, 2), promotionDiscount: 3.2 })).toBeNull()
    const lineDiscounts = promotions.map(({ campaignId, units, discount }) => ({ index: 0, campaignId, discountedUnits: units, discount }))
    expect(giftLine({ lineDiscounts, giftRules: [{ index: 0, rules: [rule] }] }, 0)).toEqual({ units: 1, discount: 8 })
    expect(giftLine({ lineDiscounts: lineDiscounts.slice(1, 2), giftRules: [{ index: 0, rules: [rule] }] }, 0)).toBeNull()
  })

  it('reads a cart line only when the gift campaign is the applied discount', () => {
    const lineDiscounts = [{ index: 1, campaignId: 'g', discountedUnits: 1, discount: 8 }]
    expect(giftLine({ lineDiscounts, giftRules: [{ index: 1, rules: [rule] }] }, 1)).toEqual({ units: 1, discount: 8 })
    expect(giftLine({ lineDiscounts, giftRules: [{ index: 1, rules: [rule] }] }, 0)).toBeNull()
    expect(giftLine({ lineDiscounts }, 1)).toBeNull()
  })
})
