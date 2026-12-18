import { describe, expect, it } from 'vitest'
import {
  buyXGetYGroupKey, buyXGetYHints, calculateBuyXGetY, calculateBuyXGetYCampaigns, normalizeBuyXGetYSettings, recalculateGiftRules,
  type BuyXGetYLine, type BuyXGetYRule, type BuyXGetYSettings,
} from './buy-x-get-y'

const rule = (buyQuantity: number, getQuantity: number, extra: Partial<BuyXGetYSettings> = {}): BuyXGetYSettings => ({
  giftMechanic: 'cheapest', buyQuantity, getQuantity, maxApplications: null, ...extra,
})
const lines = (...items: Array<[key: string, price: number, quantity?: number]>): BuyXGetYLine[] =>
  items.map(([key, price, quantity = 1], index) => ({ index, key, price, quantity }))
/** Free units per group key: comparable between carts whose lines come in a different order. */
const freeByKey = (settings: BuyXGetYSettings, cart: BuyXGetYLine[]): Record<string, number> =>
  Object.fromEntries(calculateBuyXGetY(settings, cart).lines
    .map((line) => [cart.find((item) => item.index === line.index)!.key, line.discountedUnits] as [string, number])
    .sort(([a], [b]) => a.localeCompare(b)))

function permutations<T>(items: T[]): T[][] {
  return items.length < 2 ? [items] : items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]))
}

describe('cheapest item free', () => {
  it('2+1 gives the cheapest of three different prices for free', () => {
    const result = calculateBuyXGetY(rule(2, 1), lines(['a', 10], ['b', 7], ['c', 8]))
    expect(result).toEqual({ discountCents: 700, eligibleCents: 2500, applications: 1, lines: [{ index: 1, discountedUnits: 1, discountCents: 700 }], usedIndexes: [0, 1, 2] })
  })

  it('repeats per group of X+Y: prices 10/9/8/7/6/5 give 8 and 5, not 6 and 5', () => {
    const cart = lines(['a', 10], ['b', 9], ['c', 8], ['d', 7], ['e', 6], ['f', 5])
    expect(freeByKey(rule(2, 1), cart)).toEqual({ c: 1, f: 1 })
    expect(calculateBuyXGetY(rule(2, 1), cart)).toMatchObject({ discountCents: 1300, applications: 2 })
  })

  it.each([
    [1, 1, { b: 1, d: 1, f: 1 }, 9 + 7 + 5],
    [2, 1, { c: 1, f: 1 }, 8 + 5],
    [3, 1, { d: 1 }, 7],
    [3, 2, { d: 1, e: 1 }, 7 + 6],
    [1, 2, { b: 1, c: 1, e: 1, f: 1 }, 9 + 8 + 6 + 5],
  ])('%i+%i on 10/9/8/7/6/5', (buy, get, free, euros) => {
    const cart = lines(['a', 10], ['b', 9], ['c', 8], ['d', 7], ['e', 6], ['f', 5])
    expect(freeByKey(rule(buy, get), cart)).toEqual(free)
    expect(calculateBuyXGetY(rule(buy, get), cart).discountCents).toBe(euros * 100)
  })

  it('gives nothing for an incomplete group', () => {
    expect(calculateBuyXGetY(rule(2, 1), lines(['a', 10], ['b', 7]))).toMatchObject({ discountCents: 0, applications: 0, lines: [], usedIndexes: [] })
    expect(calculateBuyXGetY(rule(3, 2), lines(['a', 10, 4]))).toMatchObject({ discountCents: 0, lines: [] })
  })

  it('leaves the cheapest leftover units of an incomplete last group paid', () => {
    // 5 units: one full group (10, 9, 8); 2 and 1 wait for a third unit.
    expect(freeByKey(rule(2, 1), lines(['a', 10], ['b', 9], ['c', 8], ['d', 2], ['e', 1]))).toEqual({ c: 1 })
  })

  it('splits a line between paid and free units', () => {
    // Sorted 10 10 10 | 6 6 6 | 6: one unit of each line is free.
    expect(freeByKey(rule(2, 1), lines(['a', 10, 3], ['b', 6, 4]))).toEqual({ a: 1, b: 1 })
  })

  it('does not depend on the order of the cart lines, equal prices included', () => {
    const items: Array<[string, number, number]> = [['a', 10, 2], ['b', 8, 1], ['c', 8, 1], ['d', 5, 3]]
    for (const settings of [rule(2, 1), rule(1, 1), rule(3, 2), rule(2, 1, { maxApplications: 1 })]) {
      const results = permutations(items).map((order) => JSON.stringify(freeByKey(settings, lines(...order))))
      expect(new Set(results).size).toBe(1)
    }
  })

  it('limits the applications, keeping the most valuable groups', () => {
    const cart = lines(['a', 10], ['b', 9], ['c', 8], ['d', 7], ['e', 6], ['f', 5])
    expect(calculateBuyXGetY(rule(2, 1, { maxApplications: 1 }), cart)).toMatchObject({ discountCents: 800, applications: 1, usedIndexes: [0, 1, 2] })
  })

  it('ignores zero prices and invalid quantities', () => {
    expect(calculateBuyXGetY(rule(1, 1), lines(['a', 10], ['b', 0], ['c', 5, 0], ['d', 5, 1.5]))).toMatchObject({ discountCents: 0, eligibleCents: 1000 })
  })

  it('handles huge quantities without expanding units', () => {
    expect(calculateBuyXGetY(rule(2, 1), lines(['a', 1, 3_000_000_000]))).toMatchObject({ applications: 1_000_000_000, discountCents: 100_000_000_000 })
  })

  it('matches a unit-by-unit calculation on many carts', () => {
    let seed = 7
    const next = (max: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max }
    for (let run = 0; run < 300; run += 1) {
      const buy = 1 + next(4); const get = 1 + next(3)
      const cart = lines(...Array.from({ length: 1 + next(5) }, (_, i) => [`p${i}`, (1 + next(2000)) / 100, 1 + next(6)] as [string, number, number]))
      const units = cart.flatMap((line) => Array<number>(line.quantity).fill(Math.round(line.price * 100))).sort((a, b) => b - a)
      let expected = 0
      for (let start = 0; start + buy + get <= units.length; start += buy + get) {
        expected += units.slice(start + buy, start + buy + get).reduce((sum, cents) => sum + cents, 0)
      }
      expect(calculateBuyXGetY(rule(buy, get), cart).discountCents).toBe(expected)
    }
  })
})

describe('same product free', () => {
  const same = (buy: number, get: number, extra: Partial<BuyXGetYSettings> = {}) => rule(buy, get, { giftMechanic: 'same_product', ...extra })

  it('counts every product on its own', () => {
    // Three different products never make a 2+1 group; three units of one product do.
    expect(calculateBuyXGetY(same(2, 1), lines(['a', 10], ['b', 10], ['c', 10])).discountCents).toBe(0)
    expect(freeByKey(same(2, 1), lines(['a', 10, 3], ['b', 5, 2]))).toEqual({ a: 1 })
  })

  it('repeats within a product and across products', () => {
    expect(freeByKey(same(2, 1), lines(['a', 10, 7], ['b', 5, 3]))).toEqual({ a: 2, b: 1 })
    expect(freeByKey(same(3, 2), lines(['a', 10, 11]))).toEqual({ a: 4 })
  })

  it('joins separate cart lines of the same product and variant', () => {
    expect(calculateBuyXGetY(same(2, 1), lines(['a', 10, 2], ['b', 3], ['a', 10, 1]))).toMatchObject({ discountCents: 1000, applications: 1 })
  })

  it('keeps variants of one product apart', () => {
    const red = buyXGetYGroupKey('p1', 'Color=Red'); const blue = buyXGetYGroupKey('p1', 'Color=Blue')
    expect(red).not.toBe(blue)
    expect(calculateBuyXGetY(same(2, 1), lines([red, 10, 2], [blue, 10, 1])).discountCents).toBe(0)
    expect(calculateBuyXGetY(same(2, 1), lines([red, 10, 3], [blue, 10, 1])).discountCents).toBe(1000)
  })

  it('spends a limit on the most valuable products, whatever the order', () => {
    const items: Array<[string, number, number]> = [['a', 4, 3], ['b', 9, 3], ['c', 6, 6]]
    for (const order of permutations(items)) {
      expect(freeByKey(same(2, 1, { maxApplications: 2 }), lines(...order))).toEqual({ b: 1, c: 1 })
    }
  })
})

describe('several campaigns in one cart', () => {
  const campaign = (id: string, settings: BuyXGetYSettings, cart: BuyXGetYLine[]) => ({ id, settings, lines: cart })

  it('adds up campaigns on different products', () => {
    const cart = lines(['a', 10, 2], ['b', 6, 3])
    const result = calculateBuyXGetYCampaigns([campaign('one', rule(1, 1), [cart[0]]), campaign('two', rule(2, 1), [cart[1]])])
    expect(result).toMatchObject({ discountCents: 1600, campaignIds: ['one', 'two'] })
    expect(result.lines.map((line) => [line.index, line.campaignId])).toEqual([[0, 'one'], [1, 'two']])
  })

  it('never counts a unit twice: overlapping campaigns apply only the better one', () => {
    const cart = lines(['a', 10, 2])
    const overlapping = [campaign('weak', rule(1, 1, { maxApplications: 1 }), cart), campaign('strong', rule(1, 1), lines(['a', 10, 2]))]
    expect(calculateBuyXGetYCampaigns(overlapping)).toMatchObject({ discountCents: 1000, lines: [{ index: 0, discountedUnits: 1 }] })
    const better = calculateBuyXGetYCampaigns([campaign('3+1', rule(3, 1), lines(['a', 10, 4])), campaign('1+1', rule(1, 1), lines(['a', 10, 4]))])
    expect(better).toMatchObject({ discountCents: 2000, campaignIds: ['1+1'] })
  })

  it('leaves products free for another campaign when the first one is incomplete', () => {
    const cart = lines(['a', 10, 2])
    expect(calculateBuyXGetYCampaigns([campaign('3+1', rule(3, 1), cart), campaign('1+1', rule(1, 1), cart)])).toMatchObject({ discountCents: 1000, campaignIds: ['1+1'] })
  })
})

describe('normalizeBuyXGetYSettings', () => {
  const input = { giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, targetBrands: ['Kallos'] }

  it('accepts rule targeting and defaults to unlimited repeats', () => {
    expect(normalizeBuyXGetYSettings({ ...input, targetBrandLineIds: ['l1', 'l1'], excludedProductIds: ['p9'], excludeSaleItems: true })).toEqual({ ok: true, value: {
      giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, productIds: [], excludedProductIds: ['p9'], excludeSaleItems: true,
      targetBrands: ['Kallos'], targetBrandLineIds: ['l1'], targetCategories: [], targetSubcategories: [],
    } })
  })

  it('drops the other targets when products are listed explicitly', () => {
    expect(normalizeBuyXGetYSettings({ ...input, productIds: ['p1', 'p2'], targetCategories: ['hair'] })).toMatchObject({
      ok: true, value: { productIds: ['p1', 'p2'], targetBrands: [], targetCategories: [] },
    })
  })

  it.each([
    [{ buyQuantity: 0 }, 'invalid_buy_quantity'],
    [{ buyQuantity: 1.5 }, 'invalid_buy_quantity'],
    [{ buyQuantity: 100 }, 'invalid_buy_quantity'],
    [{ getQuantity: 0 }, 'invalid_get_quantity'],
    [{ giftMechanic: 'fixed_gift' }, 'invalid_gift_mechanic'],
    [{ maxApplications: -1 }, 'invalid_max_applications'],
    [{ maxApplications: 1000 }, 'invalid_max_applications'],
    [{ targetBrands: [] }, 'targets_required'],
  ])('rejects %j', (patch, error) => {
    expect(normalizeBuyXGetYSettings({ ...input, ...patch })).toEqual({ ok: false, error })
  })
})

describe('buyXGetYHints', () => {
  it('tells how many units complete the next group', () => {
    expect(buyXGetYHints(rule(2, 1), lines(['a', 10]))).toEqual([{ missingUnits: 2 }])
    expect(buyXGetYHints(rule(2, 1), lines(['a', 10], ['b', 8]))).toEqual([{ missingUnits: 1 }])
    expect(buyXGetYHints(rule(3, 2), lines(['a', 10, 7]))).toEqual([{ missingUnits: 3 }])
  })

  it('says nothing for a complete group, an empty cart or a reached limit', () => {
    expect(buyXGetYHints(rule(2, 1), lines(['a', 10, 3]))).toEqual([])
    expect(buyXGetYHints(rule(2, 1), [])).toEqual([])
    expect(buyXGetYHints(rule(2, 1, { maxApplications: 1 }), lines(['a', 10, 4]))).toEqual([])
  })

  it('counts every product apart for identical items and points at its line', () => {
    const same = rule(2, 1, { giftMechanic: 'same_product' })
    expect(buyXGetYHints(same, lines(['a', 10, 2], ['b', 8, 3], ['c', 5]))).toEqual([{ index: 0, missingUnits: 1 }, { index: 2, missingUnits: 2 }])
  })
})

describe('recalculateGiftRules', () => {
  const snapshot = (campaignId: string, extra: Partial<BuyXGetYRule> = {}): BuyXGetYRule => ({
    campaignId, giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0, ...extra,
  })

  it('repeats the calculation from the rules stored with the lines', () => {
    const rules = [snapshot('c1')]
    expect(recalculateGiftRules([{ index: 0, key: 'a', price: 10, quantity: 1, rules }, { index: 1, key: 'b', price: 9, quantity: 1, rules }, { index: 2, key: 'c', price: 8, quantity: 1, rules }, { index: 3, key: 'd', price: 1, quantity: 5 }]))
      .toMatchObject({ discountCents: 800, lines: [{ index: 2, campaignId: 'c1', discountedUnits: 1, discountCents: 800 }] })
    expect(recalculateGiftRules([{ index: 0, key: 'a', price: 10, quantity: 1, rules }, { index: 1, key: 'b', price: 9, quantity: 1, rules }]).discountCents).toBe(0)
  })

  it('drops a campaign whose minimum order amount is no longer reached', () => {
    const rules = [snapshot('c1', { minOrderAmount: 30 })]
    const line = (quantity: number) => [{ index: 0, key: 'a', price: 10, quantity, rules }]
    expect(recalculateGiftRules(line(3)).discountCents).toBe(1000)
    expect(recalculateGiftRules([...line(2), { index: 1, key: 'b', price: 5, quantity: 1, rules }]).discountCents).toBe(0)
  })

  it('keeps two campaigns apart', () => {
    expect(recalculateGiftRules([
      { index: 0, key: 'a', price: 10, quantity: 3, rules: [snapshot('c1')] },
      { index: 1, key: 'b', price: 6, quantity: 2, rules: [snapshot('c2', { buyQuantity: 1 })] },
    ])).toMatchObject({ discountCents: 1600, campaignIds: ['c1', 'c2'] })
  })
})
