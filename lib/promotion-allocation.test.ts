import { describe, expect, it } from 'vitest'
import { calculateBuyXGetY, type BuyXGetYRule } from './buy-x-get-y'
import { allocatePromotions, type PromotionLine, type PromotionRule, type PromotionTerm } from './promotion-allocation'

const gift = (campaignId: string, buyQuantity: number, getQuantity: number, extra: Partial<BuyXGetYRule> = {}): BuyXGetYRule =>
  ({ campaignId, giftMechanic: 'cheapest', buyQuantity, getQuantity, maxApplications: null, minOrderAmount: 0, ...extra })
const percent = (campaignId: string, value: number, extra: Partial<PromotionTerm> = {}): PromotionTerm =>
  ({ type: 'percent', campaignId, percent: value, minOrderAmount: 0, ...extra })
const second = (campaignId: string, value: number, extra: Partial<PromotionTerm> = {}): PromotionTerm =>
  ({ type: 'second_item', campaignId, percent: value, minOrderAmount: 0, ...extra })
const cart = (...items: Array<[key: string, price: number, quantity: number, rules: PromotionRule[]]>): PromotionLine[] =>
  items.map(([key, price, quantity, rules], index) => ({ index, key, price, quantity, rules }))

/** [product, campaign, units, cents], comparable between carts with another line order. */
const split = (lines: PromotionLine[]) => allocatePromotions(lines).lines
  .map((entry) => `${lines.find((line) => line.index === entry.index)!.key} ${entry.campaignId} ${entry.discountedUnits} ${entry.discountCents}`).sort()

function permutations<T>(items: T[]): T[][] {
  return items.length < 2 ? [items] : items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]))
}

let seed = 11
/** Repeatable random numbers (mulberry32). */
const next = (max: number): number => {
  seed = (seed + 0x6D2B79F5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return Math.floor(((t ^ (t >>> 14)) >>> 0) / 4294967296 * max)
}

/** No unit is used by two campaigns, and the shares add up. */
const expectValid = (lines: PromotionLine[], result = allocatePromotions(lines)) => {
  const used = new Map<number, number>()
  for (const entry of result.used) used.set(entry.index, (used.get(entry.index) ?? 0) + entry.units)
  for (const line of lines) expect(used.get(line.index) ?? 0).toBeLessThanOrEqual(line.quantity)
  expect(result.lines.reduce((sum, line) => sum + line.discountCents, 0)).toBe(result.discountCents)
}

const valueOf = (rule: PromotionRule, lines: PromotionLine[]): number => {
  if (!('type' in rule)) return calculateBuyXGetY(rule, lines).discountCents
  if (rule.type === 'percent') return lines.reduce((sum, line) => sum + line.price * line.quantity * rule.percent, 0)
  const pairs = { giftMechanic: 'cheapest' as const, buyQuantity: 1, getQuantity: 1, maxApplications: rule.maxPairs }
  return calculateBuyXGetY(pairs, lines).discountCents * rule.percent / 100
}

/** Tries every way to hand the units out to the campaigns. */
function bestByBruteForce(lines: PromotionLine[]): number {
  const units = lines.flatMap((line) => Array.from({ length: line.quantity }, () => line))
  const rules = [...new Map(lines.flatMap((line) => line.rules.map((rule) => [rule.campaignId, rule] as const))).values()]
  const visit = (position: number, taken: Map<string, PromotionLine[]>): number => {
    if (position === units.length) return rules.reduce((sum, rule) => sum + valueOf(rule, taken.get(rule.campaignId) ?? []), 0)
    const line = units[position]
    return Math.max(visit(position + 1, taken), ...line.rules.map((rule) =>
      visit(position + 1, new Map(taken).set(rule.campaignId, [...taken.get(rule.campaignId) ?? [], { ...line, quantity: 1 }]))))
  }
  return visit(0, new Map())
}

describe('independent campaigns', () => {
  it('adds up 25% and 35% on two brands: 60 € instead of 35 €', () => {
    const result = allocatePromotions(cart(['a', 100, 1, [percent('p25', 25)]], ['b', 100, 1, [percent('p35', 35)]]))
    expect(result.discountCents).toBe(6000)
    expect(result.lines).toEqual([
      { index: 0, campaignId: 'p25', discountedUnits: 1, discountCents: 2500 },
      { index: 1, campaignId: 'p35', discountedUnits: 1, discountCents: 3500 },
    ])
  })

  it('adds up a gift, a pair and a percentage on different products', () => {
    const result = allocatePromotions(cart(['a', 10, 3, [gift('g', 2, 1)]], ['b', 20, 2, [second('s', 50)]], ['c', 30, 1, [percent('p', 10)]]))
    expect(result.discountCents).toBe(1000 + 1000 + 300)
    expect([...result.campaignIds].sort()).toEqual(['g', 'p', 's'])
  })

  it('uses the larger percentage where two overlap', () => {
    expect(split(cart(['a', 100, 1, [percent('all', 10), percent('brand', 30)]], ['b', 100, 1, [percent('all', 10)]])))
      .toEqual(['a brand 1 3000', 'b all 1 1000'])
  })
})

describe('units of one line in different campaigns', () => {
  it('gives the rest of a line to another campaign', () => {
    // Five units: 2+1 takes three, 1+1 the other two.
    expect(split(cart(['a', 10, 5, [gift('2+1', 2, 1, { maxApplications: 1 }), gift('1+1', 1, 1, { maxApplications: 1 })]]))).toEqual(['a 1+1 1 1000', 'a 2+1 1 1000'])
  })

  it('discounts the units outside a group by the percentage', () => {
    const result = allocatePromotions(cart(['a', 10, 4, [gift('g', 2, 1), percent('p', 20)]]))
    expect(result.discountCents).toBe(1000 + 200)
    expect(result.used).toEqual([{ index: 0, campaignId: 'g', units: 3 }, { index: 0, campaignId: 'p', units: 1 }])
  })

  it('never gives a unit of a group a second discount', () => {
    expect(allocatePromotions(cart(['a', 10, 3, [gift('g', 2, 1), percent('p', 20)]])).discountCents).toBe(1000)
    expect(allocatePromotions(cart(['a', 10, 3, [gift('g', 2, 1), percent('p', 40)]]))).toMatchObject({ discountCents: 1200, campaignIds: ['p'] })
  })

  it('leaves an expensive unit to the percentage when that is better', () => {
    // 30% of the unit for 100 plus a free unit for 10; a group with the expensive unit would bring 10 + 3.
    const rules = [gift('g', 2, 1), percent('p', 30)]
    expect(split(cart(['x', 100, 1, rules], ['y', 10, 3, rules]))).toEqual(['x p 1 3000', 'y g 1 1000'])
  })

  it('prefers a plain percentage when a group brings the same', () => {
    expect(allocatePromotions(cart(['a', 10, 2, [gift('g', 1, 1), percent('p', 50)]]))).toMatchObject({ discountCents: 1000, campaignIds: ['p'] })
  })
})

describe('overlapping gift campaigns', () => {
  it('applies the better of two campaigns that need the same units', () => {
    expect(allocatePromotions(cart(['a', 10, 4, [gift('3+1', 3, 1), gift('1+1', 1, 1)]]))).toMatchObject({ discountCents: 2000, campaignIds: ['1+1'] })
  })

  it('leaves units free for another campaign when the first one is incomplete', () => {
    expect(allocatePromotions(cart(['a', 10, 2, [gift('3+1', 3, 1), gift('1+1', 1, 1)]]))).toMatchObject({ discountCents: 1000, campaignIds: ['1+1'] })
  })
})

describe('limits and conditions', () => {
  it('spends a limit across all products of the campaign', () => {
    const same = gift('g', 1, 1, { giftMechanic: 'same_product', maxApplications: 2 })
    expect(split(cart(['a', 4, 4, [same]], ['b', 9, 2, [same]], ['c', 6, 2, [same]]))).toEqual(['b g 1 900', 'c g 1 600'])
  })

  it('applies a campaign only from its minimum order amount, which covers the whole cart', () => {
    const lines = cart(['a', 10, 3, [gift('g', 2, 1, { minOrderAmount: 35 }), percent('p', 10, { minOrderAmount: 30 })]])
    expect(allocatePromotions(lines).campaignIds).toEqual(['p'])
    expect(allocatePromotions([...lines, ...cart(['b', 5, 1, []]).map((line) => ({ ...line, index: 1 }))]).campaignIds).toEqual(['g'])
    expect(allocatePromotions(lines, 2999).discountCents).toBe(0)
  })

  it('ignores zero prices, broken quantities and empty carts', () => {
    expect(allocatePromotions([])).toEqual({ discountCents: 0, lines: [], campaignIds: [], used: [] })
    expect(allocatePromotions(cart(['a', 0, 2, [percent('p', 10)]], ['b', 5, 1.5, [percent('p', 10)]], ['c', 5, 0, [gift('g', 1, 1)]])).discountCents).toBe(0)
  })
})

describe('rounding', () => {
  it('rounds a percentage once per campaign and shares the cents out by line', () => {
    const result = allocatePromotions(cart(['a', 12.35, 2, [percent('p', 35)]], ['b', 9.99, 1, [percent('q', 15)]], ['c', 0.33, 1, [percent('p', 35)]]))
    // 35% of 25.03 = 8.7605; 15% of 9.99 = 1.4985.
    expect(result.discountCents).toBe(876 + 150)
    expect(result.lines.reduce((sum, line) => sum + line.discountCents, 0)).toBe(result.discountCents)
  })

  it('rounds a discounted pair half up per line', () => {
    expect(allocatePromotions(cart(['a', 3.33, 2, [second('s', 15)]])).discountCents).toBe(50)
  })
})

describe('the best allowed combination', () => {
  const randomCart = (maxUnits: number): PromotionLine[] => {
    const limit = () => (next(3) === 0 ? 1 + next(2) : null)
    const pool: PromotionRule[] = [
      percent('p1', 5 * (1 + next(10))), percent('p2', 5 * (1 + next(10))),
      second('s1', 10 * (1 + next(10)), { maxPairs: limit() }),
      gift('g1', 1 + next(3), 1 + next(2), { maxApplications: limit() }),
      gift('g2', 1 + next(2), 1, { giftMechanic: next(2) ? 'same_product' : 'cheapest', maxApplications: limit() }),
    ]
    const campaigns = pool.filter(() => next(5) > 1)
    let left = maxUnits
    const items: Array<[string, number, number, PromotionRule[]]> = []
    for (let i = 0; i < 4 && left > 0; i += 1) {
      const quantity = Math.min(left, 1 + next(4))
      left -= quantity
      items.push([`k${i}`, 1 + next(20), quantity, campaigns.filter(() => next(4) > 0)])
    }
    return cart(...items)
  }

  it('matches a full search on small carts', () => {
    for (let run = 0; run < 150; run += 1) {
      const lines = randomCart(6)
      expect(allocatePromotions(lines).discountCents, JSON.stringify(lines)).toBe(Math.round(bestByBruteForce(lines)))
    }
  }, 60_000)

  it('does not depend on the order of lines and campaigns', () => {
    for (let run = 0; run < 60; run += 1) {
      const lines = randomCart(12)
      const expected = split(lines)
      for (const order of permutations(lines)) {
        expect(split(order.map((line, index) => ({ ...line, index, rules: [...line.rules].reverse() })))).toEqual(expected)
      }
    }
  })

  it('uses every unit once and adds up to the lines', () => {
    for (let run = 0; run < 300; run += 1) {
      expectValid(randomCart(40))
    }
  })
})

describe('large carts', () => {
  it('does not expand huge quantities', () => {
    const result = allocatePromotions(cart(['a', 1, 3_000_000_001, [gift('2+1', 2, 1), gift('1+1', 1, 1), percent('p', 10)]]))
    // 1+1 for 3,000,000,000 units and 10% for the last one.
    expect(result.discountCents).toBe(150_000_000_000 + 10)
  })

  it('stays bounded and never worse than one campaign when a full search is too large', () => {
    const rules = Array.from({ length: 12 }, (_, i) => gift(`g${String(i).padStart(2, '0')}`, 1 + (i * 7) % 11, 1 + i % 4, { maxApplications: i % 3 === 0 ? 50 : null }))
    const lines = cart(...Array.from({ length: 300 }, (_, i): [string, number, number, PromotionRule[]] =>
      [`k${i}`, (100 + (i * 37) % 900) / 10, 1 + (i * 13) % 40, rules.filter((_, r) => (i + r) % 5 !== 0)]))
    const result = allocatePromotions(lines)
    const single = Math.max(...rules.map((rule) => allocatePromotions(lines.map((line) => ({ ...line, rules: line.rules.filter((own) => own === rule) }))).discountCents))
    expect(result.discountCents).toBeGreaterThanOrEqual(single)
    expect(allocatePromotions([...lines].reverse()).discountCents).toBe(result.discountCents)
    expectValid(lines, result)
  })

  it('finds the best combination for hundreds of products that are counted one by one', () => {
    // 2+1 of one product for 300 products, all linked by a campaign for any two of them.
    const rules = [gift('same', 2, 1, { giftMechanic: 'same_product' }), gift('any', 1, 1, { maxApplications: 1 })]
    const lines = cart(...Array.from({ length: 300 }, (_, i): [string, number, number, PromotionRule[]] => [`k${String(i).padStart(3, '0')}`, 400 - i, 5, rules]))
    // The two units left of the most expensive product make the pair.
    expect(allocatePromotions(lines)).toMatchObject({ discountCents: lines.reduce((sum, line) => sum + line.price * 100, 0) + 40_000 })
  })

  it('uses a unit once when one campaign takes part in several separate searches', () => {
    // "same" counts every product on its own, so the two products are solved apart; both are too large for a full search.
    const same = gift('same', 2, 1, { giftMechanic: 'same_product' })
    const big = (id: string) => [gift(`${id}1`, 60, 39, { maxApplications: 900 }), gift(`${id}2`, 50, 49, { maxApplications: 900 })]
    const lines = cart(['a', 10, 200_000, [same, ...big('x')]], ['b', 8, 200_000, [same, ...big('y')]])
    expectValid(lines)
  })
})
