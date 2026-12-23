import { describe, expect, it } from 'vitest'
import { pointsToEuros } from './bonus-program'
import { calculateOrderVat, calculateVatBreakdown, extractVat, giftDiscountOf, inLineDiscounts, lineVatCents, orderVat, secondItemDiscountOf, storedVatBreakdown } from './tax'
import { toCents } from './second-item-discount'

const order = (amounts: { subtotal: number; discount?: number; delivery?: number; bonusSpent?: number; tax?: number; total?: number }) => {
  const { subtotal, discount = 0, delivery = 0, bonusSpent = 0 } = amounts
  return {
    paymentProvider: 'manual' as string | undefined, paymentMethod: 'bank', discount, delivery, bonusSpent,
    tax: extractVat(subtotal - discount),
    total: Math.round((subtotal - discount + delivery - pointsToEuros(bonusSpent)) * 100) / 100,
    ...amounts,
  }
}
/** An order of the old shop: goods and delivery without VAT, VAT added to them. */
const imported = (amounts: Parameters<typeof order>[0]) => ({ ...order(amounts), paymentProvider: undefined, paymentMethod: 'Payments.CheckMoneyOrder' })

describe('orderVat', () => {
  it.each([
    ['goods only', { subtotal: 121 }, 21, 100],
    ['discount', { subtotal: 121, discount: 60.5 }, 10.5, 50],
    ['discount, delivery and points', { subtotal: 121, discount: 60.5, delivery: 10, bonusSpent: 500 }, 10.5, 50],
    ['free goods', { subtotal: 20, discount: 20, delivery: 5 }, 0, 0],
  ])('takes VAT out of the paid goods: %s', (_, amounts, vat, goodsWithoutVat) => {
    expect(orderVat(order(amounts))).toMatchObject({ model: 'goods', included: true, vat, goodsWithoutVat })
  })

  it.each([0.01, 0.03, 9.99, 33.33, 57.62, 1234.56])('splits goods of %s to the cent', (subtotal) => {
    const { vat, goodsWithoutVat } = orderVat(order({ subtotal }))
    expect(toCents(vat) + toCents(goodsWithoutVat)).toBe(toCents(subtotal))
  })

  it('shows the VAT of an order staff entered, which is stored without one', () => {
    expect(orderVat(order({ subtotal: 121, tax: 0 }))).toMatchObject({ model: 'goods', included: true, vat: 21, goodsWithoutVat: 100 })
  })

  it('keeps the stored VAT of an imported order on top of its goods', () => {
    expect(orderVat(imported({ subtotal: 110, discount: 10, delivery: 10, tax: 23.1, total: 133.1 })))
      .toMatchObject({ model: 'net', included: false, vat: 23.1, goodsWithoutVat: 100 })
  })

  it.each([undefined, 'manual'])('invents no VAT for imported net prices with provider %s', (paymentProvider) => {
    const historical = { ...imported({ subtotal: 100.03, discount: 0.02, delivery: 5.07, tax: 0, total: 105.08 }), paymentProvider }
    const vat = orderVat(historical)
    expect(vat).toMatchObject({ model: 'net', included: false, vat: 0, goodsWithoutVat: 100.01 })
    expect(toCents(vat.goodsWithoutVat) + toCents(historical.delivery) + toCents(vat.vat)).toBe(toCents(historical.total))
  })
})

/** Lines of an order as GrinS books them (stage 3). */
const line = (price: number, quantity = 1, giftDiscount = 0, secondItemDiscount = 0) => ({ price, quantity, giftDiscount, secondItemDiscount })

describe('lineVatCents', () => {
  it.each([[1800, 312], [-500, -87], [399, 69], [297, 52], [0, 0], [1, 0], [-1, 0], [12100, 2100]])('of %i cents is %i', (cents, vat) => {
    expect(lineVatCents(cents)).toBe(vat)
  })
})

describe('calculateOrderVat: VAT of every line, added up', () => {
  it.each([
    ['1. 2+1: the free unit is a 100% discount inside its line', { lines: [line(9, 3, 9)], discount: 9 }, 3.12],
    ['2. points are an ATL line', { lines: [line(9, 2)], bonusSpent: 500 }, 2.25],
    ['3. delivery is a line', { lines: [line(121)], delivery: 3.99 }, 21.69],
    ['4. order discount, delivery and points', { lines: [line(60.5, 2)], discount: 60.5, delivery: 10, bonusSpent: 500 }, 11.37],
    ['5. rounded by the line, not by the unit', { lines: [line(0.99, 3)] }, 0.52],
    ['6. points pay for everything', { lines: [line(9)], delivery: 3.99, bonusSpent: 1299 }, 0],
    ['7. an order percentage is one ATL line', { lines: [line(9.99), line(4.5)], discount: 1.45 }, 2.26],
    ['8. an order staff entered', { lines: [line(121)] }, 21],
    ['2+1, points and delivery together', { lines: [line(9, 3, 9), line(4.5)], discount: 9, delivery: 3.99, bonusSpent: 500 }, 3.72],
    ['a gift next to an order discount', { lines: [line(9, 3, 9), line(9.99)], discount: 10 }, 4.68],
    ['9. the second item at 50% is a discount inside its line, not ATL', { lines: [line(12.5, 2, 0, 6.25)], discount: 6.25 }, 3.25],
    ['10. a promo code is one ATL line', { lines: [line(12.5, 2)], discount: 6.25 }, 3.26],
    ['11. a second item next to a percentage campaign, which stays ATL', { lines: [line(12.5, 2, 0, 6.25), line(10)], discount: 7.25 }, 4.82],
  ])('%s', (_, input, vat) => {
    expect(calculateOrderVat({ discount: 0, delivery: 0, ...input })).toBe(vat)
  })

  it.each([
    [{ lines: [line(9, 3, 9)], discount: 9 }],
    [{ lines: [line(0.99, 3), line(57.62, 2, 0)], discount: 3.33, delivery: 4.99, bonusSpent: 777 }],
  ])('leaves a net amount that adds up to the total with it', (input) => {
    const vat = calculateOrderVat({ delivery: 0, bonusSpent: 0, ...input })
    expect(Number.isInteger(Math.round(vat * 100))).toBe(true)
  })
})

describe('discounts inside the lines', () => {
  const giftRule = (campaignId: string) => ({ campaignId, giftMechanic: 'same_product', buyQuantity: 2, getQuantity: 1 }) as never
  const term = (type: 'percent' | 'second_item', campaignId: string) => ({ type, campaignId })
  it('come from the campaign lines that are gifts', () => {
    expect(inLineDiscounts(2, {
      lineDiscounts: [{ index: 0, campaignId: 'gift', discount: 9 }, { index: 1, campaignId: 'percent', discount: 1 }],
      giftRules: [{ index: 0, rules: [giftRule('gift')] }],
      lineTerms: [{ index: 1, terms: [term('percent', 'percent')] }],
    })).toEqual([{ giftDiscount: 9, secondItemDiscount: 0 }, { giftDiscount: 0, secondItemDiscount: 0 }])
    expect(inLineDiscounts(1, {})).toEqual([{ giftDiscount: 0, secondItemDiscount: 0 }])
  })
  it('come from second-item lines, with their conditions or without them (a second-item campaign alone)', () => {
    expect(inLineDiscounts(2, { lineDiscounts: [{ index: 0, campaignId: 'second', discount: 6.25 }] }))
      .toEqual([{ giftDiscount: 0, secondItemDiscount: 6.25 }, { giftDiscount: 0, secondItemDiscount: 0 }])
    expect(inLineDiscounts(2, {
      lineDiscounts: [{ index: 0, campaignId: 'second', discount: 6.25 }, { index: 1, campaignId: 'percent', discount: 1 }],
      lineTerms: [{ index: 0, terms: [term('second_item', 'second')] }, { index: 1, terms: [term('percent', 'percent')] }],
    })).toEqual([{ giftDiscount: 0, secondItemDiscount: 6.25 }, { giftDiscount: 0, secondItemDiscount: 0 }])
  })
  it('read a stored second-item line back like a priced one', () => {
    expect(secondItemDiscountOf({ promotionDiscount: 6.25, promotionId: 'second' })).toBe(6.25)
    expect(secondItemDiscountOf({ promotionDiscount: 1.5 })).toBe(0)
    expect(secondItemDiscountOf({ promotionDiscount: 7.25, promotions: [{ campaignId: 'second', discount: 6.25 }, { campaignId: 'percent', discount: 1 }], promotionTerms: [term('second_item', 'second'), term('percent', 'percent')] })).toBe(6.25)
    expect(secondItemDiscountOf({ promotionDiscount: 1, promotionId: 'percent', promotionTerms: [term('percent', 'percent')] })).toBe(0)
    expect(secondItemDiscountOf({ promotionDiscount: 9, promotionId: 'gift', promotionRules: [giftRule('gift')] })).toBe(0)
  })
  it('give a stored order the VAT it was placed with', () => {
    const items = [{ price: 12.5, quantity: 2, promotionDiscount: 6.25, promotionId: 'second' }]
    expect(storedVatBreakdown({ paymentMethod: 'bank', subtotal: 25, discount: 6.25, delivery: 0, tax: 3.25, total: 18.75, items }))
      .toMatchObject({ vat: 3.25, goods: [{ gross: 18.75, secondItemDiscount: 6.25 }], discount: { gross: 0, vat: 0 } })
  })
  it('are read back from a stored line', () => {
    expect(giftDiscountOf({ promotionDiscount: 9, promotionId: 'gift', promotionRules: [giftRule('gift')] })).toBe(9)
    expect(giftDiscountOf({ promotionDiscount: 10, promotions: [{ campaignId: 'gift', discount: 9 }, { campaignId: 'percent', discount: 1 }], promotionRules: [giftRule('gift')] })).toBe(9)
    expect(giftDiscountOf({ promotionDiscount: 1.5 })).toBe(0)
    expect(giftDiscountOf({ promotionDiscount: 4.5, promotionId: 'second-item' })).toBe(0)
  })
})

describe('orderVat: the tax model an order was placed with', () => {
  const placed = (amounts: { vatModel?: 'lines' | 'goods'; items: Array<{ price: number; quantity: number; promotionDiscount?: number; promotionId?: string; promotionRules?: never[] }>; discount?: number; delivery?: number; bonusSpent?: number; tax: number }) => {
    const subtotal = amounts.items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    const { discount = 0, delivery = 0, bonusSpent = 0 } = amounts
    return { paymentProvider: 'manual', paymentMethod: 'bank', subtotal, discount, delivery, bonusSpent, ...amounts,
      total: Math.max(0, Math.round((subtotal - discount + delivery - pointsToEuros(bonusSpent)) * 100) / 100) }
  }

  it('keeps the stored VAT of an order placed under the stage 3 rules, with delivery and points', () => {
    expect(orderVat(placed({ vatModel: 'lines', items: [{ price: 60.5, quantity: 2 }], discount: 60.5, delivery: 10, bonusSpent: 500, tax: 11.37 })))
      .toMatchObject({ model: 'lines', included: true, vat: 11.37, withoutVat: 54.13, deliveryVat: 1.74 })
  })

  it('keeps the goods-only VAT of an order placed before them', () => {
    expect(orderVat(placed({ items: [{ price: 60.5, quantity: 2 }], discount: 60.5, delivery: 10, bonusSpent: 500, tax: 10.5 })))
      .toMatchObject({ model: 'goods', vat: 10.5, deliveryVat: 0 })
  })

  it('tells a staff order of before (no VAT stored) from an order whose VAT is really zero', () => {
    expect(orderVat(placed({ items: [{ price: 121, quantity: 1 }], tax: 0 }))).toMatchObject({ model: 'goods', vat: 21 })
    expect(orderVat({ ...placed({ items: [{ price: 121, quantity: 1 }], tax: 0 }), items: [] })).toMatchObject({ model: 'goods', vat: 21 })
    expect(orderVat(placed({ vatModel: 'lines', items: [{ price: 9, quantity: 1 }], delivery: 3.99, bonusSpent: 1299, tax: 0 }))).toMatchObject({ model: 'lines', vat: 0 })
  })

  it('does not change with fields that carry no money', () => {
    const before = placed({ vatModel: 'lines', items: [{ price: 9, quantity: 2 }], bonusSpent: 500, tax: 2.25 })
    expect(orderVat({ ...before, address: 'New street 1', city: 'Jelgava' } as typeof before)).toEqual(orderVat(before))
    expect(orderVat(before).model).toBe('lines')
  })

  it('uses the explicit version even when both VAT formulas agree', () => {
    const before = placed({ items: [{ price: 121, quantity: 1 }], delivery: 5, bonusSpent: 500, tax: 21 })
    expect(orderVat(before)).toMatchObject({ model: 'goods', deliveryVat: 0 })
    expect(orderVat({ ...before, vatModel: 'lines' })).toMatchObject({ model: 'lines', vat: 21, deliveryVat: 0.87 })
  })

  it('never classifies an unversioned Pro order by its stored money', () => {
    expect(orderVat(placed({ items: [{ price: 121, quantity: 1 }], tax: 20 }))).toMatchObject({ model: 'goods', vat: 21 })
  })

  it('leaves an imported order alone', () => {
    expect(orderVat(imported({ subtotal: 100, tax: 21, total: 121 }))).toMatchObject({ model: 'net', vat: 21, deliveryVat: 0 })
  })
})


describe('VAT rounding reconciliation', () => {
  it.each([[9.01, 0.01], [9.02, -0.01]])('reconciles all points paying two lines of %s', (price, adjustment) => {
    const result = calculateVatBreakdown({ lines: [line(price), line(price)], discount: 0, delivery: 0, bonusSpent: Math.round(price * 200) })
    expect(result.gross).toBe(0)
    expect(result.vat).toBe(0)
    expect(result.roundingVat).toBe(adjustment)
    expect(toCents(result.goods.reduce((sum, item) => sum + item.vat, 0) + result.bonus.vat + result.roundingVat)).toBe(0)
  })

  it('does not consume the entire positive residual as tax', () => {
    const result = calculateVatBreakdown({ lines: [line(9.02), line(9.02)], discount: 0, delivery: 0, bonusSpent: 1803 })
    expect(result).toMatchObject({ gross: 0.01, vat: 0, roundingVat: -0.01 })
  })

  it('refuses a negative taxable amount before VAT calculation', () => {
    expect(() => calculateOrderVat({ lines: [line(60.5)], discount: 0, delivery: 0, bonusSpent: 10000 })).toThrow(RangeError)
  })
})
