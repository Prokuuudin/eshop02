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

describe('the result in whole cents', () => {
  const single = (id: string) => percent(id, 20)

  it('prefers the campaign that brings more after rounding, not the first of two equal percentages', () => {
    // 20% of 20.04 = 4.01; 20% of 10.02 twice = 4.00.
    const lines = cart(['a', 10.02, 1, [single('a'), single('common')]], ['b', 10.02, 1, [single('common')]])
    expect(allocatePromotions(lines)).toMatchObject({ discountCents: 401, campaignIds: ['common'] })
    expect(allocatePromotions([...lines].reverse()).discountCents).toBe(401)
  })

  it('keeps the rounding of a common percentage next to many overlapping gifts', () => {
    const gifts = Array.from({ length: 10 }, (_, i) => gift(`g${i}`, 5, 1))
    const lines = cart(...Array.from({ length: 6 }, (_, i): [string, number, number, PromotionRule[]] => [`k${i}`, 10.02, 1, [single('z'), single(`a${i}`), ...gifts]]))
    // 20% of 60.12 = 12.02; six separate campaigns bring 12.00.
    expect(allocatePromotions(lines).discountCents).toBe(1202)
  })

  it('preserves the legacy second-item discount beyond the rounding table limit', () => {
    const rules = [second('s', 50)]
    const lines = cart(...Array.from({ length: 26 }, (_, i): [string, number, number, PromotionRule[]] =>
      [`k${String(i ^ 1).padStart(2, '0')}`, 10.01, i % 2 === 0 ? 11 : 9, rules]))
    const result = allocatePromotions(lines)
    expect(result.discountCents).toBeGreaterThanOrEqual(65_078)
    expect(allocatePromotions(lines, 260_260, true).discountCents).toBe(result.discountCents)
    expect(allocatePromotions([...lines].reverse().map((line, index) => ({ ...line, index }))).discountCents).toBe(result.discountCents)
    expectValid(lines, result)
  })

  it('bounds expensive rounding while retaining the legacy allocation for historical recalculation', () => {
    const lines = cart(...Array.from({ length: 50 }, (_, i): [string, number, number, PromotionRule[]] =>
      [`k${i}`, 10.01, 200, [second('s', 33)]]))
    expect(() => allocatePromotions(lines, 10_010_000, true)).toThrow('pricing_too_complex')
    const result = allocatePromotions(lines)
    expect(result.discountCents).toBeGreaterThanOrEqual(previousCents(lines))
    expectValid(lines, result)
  })

  it('rounds pairs of equally priced products the same way in every order', () => {
    // 15% of 3.33 = 0.4995, of 6.66 = 0.999, of 9.99 = 1.4985.
    const rules = [second('s', 15)]
    for (const quantities of [[1, 3], [3, 1], [2, 4], [4, 2], [5, 1], [1, 5]]) {
      const lines = cart(['a', 3.33, quantities[0], rules], ['b', 3.33, quantities[1], rules])
      const swapped = cart(['a', 3.33, quantities[1], rules], ['b', 3.33, quantities[0], rules])
      expect(allocatePromotions(swapped).discountCents).toBe(allocatePromotions(lines).discountCents)
      expectValid(lines)
    }
  })
})

/** The calculation before campaigns added up: the best of one percentage, the pairs, and the gifts. */
function previousCents(lines: PromotionLine[]): number {
  const rules = [...new Map(lines.flatMap((line) => line.rules.map((rule) => [rule.campaignId, rule] as const))).values()]
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.campaignId.localeCompare(b.campaignId))
  const covered = (rule: PromotionRule, closed: Set<number>) => lines.filter((line) => !closed.has(line.index) && line.rules.includes(rule))
  const percentages = rules.map((rule) => ('type' in rule && rule.type === 'percent'
    ? Math.round(covered(rule, new Set()).reduce((sum, line) => sum + Math.round(line.price * 100) * line.quantity, 0) * rule.percent / 100) : 0))

  const closed = new Set<number>()
  let gifts = 0
  for (let waiting = rules.filter((rule): rule is BuyXGetYRule => !('type' in rule)); waiting.length > 0;) {
    const results = waiting.map((rule) => ({ rule, own: calculateBuyXGetY(rule, covered(rule, closed)) }))
    const best = results.reduce((top, entry) => (entry.own.discountCents > top.own.discountCents ? entry : top))
    if (best.own.discountCents <= 0) break
    gifts += best.own.discountCents
    best.own.used.forEach(({ index }) => closed.add(index))
    waiting = waiting.filter((rule) => rule !== best.rule)
  }
  closed.clear()
  let pairs = 0
  for (const rule of rules) {
    if (!('type' in rule) || rule.type !== 'second_item') continue
    const own = covered(rule, closed).sort((a, b) => b.price - a.price || a.index - b.index)
    const count = Math.min(Math.floor(own.reduce((sum, line) => sum + line.quantity, 0) / 2), rule.maxPairs ?? Infinity)
    let position = 0
    for (const line of own) {
      closed.add(line.index)
      const end = Math.min(position + line.quantity, count * 2)
      const discounted = Math.max(0, Math.floor(end / 2) - Math.floor(position / 2))
      pairs += Math.floor((Math.round(line.price * 100) * discounted * rule.percent + 50) / 100)
      position += line.quantity
    }
  }
  return Math.max(0, gifts, pairs, ...percentages)
}

describe('never below the previous calculation', () => {
  const decoys = Array.from({ length: 10 }, (_, i) => gift(`z${i}`, 3, 1, { createdAt: '2026-03-01' }))

  it.each([['the pairs', '2026-01-01', '2026-02-01'], ['2+1', '2026-02-01', '2026-01-01']])('finds three pairs among many campaigns when %s are older', (_, pairsCreated, otherCreated) => {
    const other = gift('a', 2, 1, { createdAt: otherCreated })
    const [b, c, d] = ['b', 'c', 'd'].map((id) => gift(id, 1, 1, { createdAt: pairsCreated }))
    const lines = cart(...([[other, b], [other, c], [other, d], [b], [c], [d]] as PromotionRule[][])
      .map((rules, i): [string, number, number, PromotionRule[]] => [`k${i}`, 100, 1, [...rules, ...decoys]]))
    expect(allocatePromotions(lines).discountCents).toBe(30_000)
    expect(allocatePromotions([...lines].reverse().map((line) => ({ ...line, rules: [...line.rules].reverse() }))).discountCents).toBe(30_000)
    expectValid(lines)
  })

  it('holds for carts with more overlapping campaigns than a full search can handle', () => {
    for (let run = 0; run < 120; run += 1) {
      const rules: PromotionRule[] = Array.from({ length: 8 + next(8) }, (_, i) => gift(`g${i}`, 1 + next(6), 1 + next(2), {
        maxApplications: next(2) ? 1 + next(3) : null, giftMechanic: next(3) ? 'cheapest' : 'same_product', createdAt: `2026-0${1 + next(9)}-01`,
      }))
      rules.push(percent('p1', 1 + next(40)), percent('p2', 1 + next(40)), second('s', 1 + next(100), { maxPairs: 8 }))
      const lines = cart(...Array.from({ length: 2 + next(10) }, (_, i): [string, number, number, PromotionRule[]] =>
        [`k${String(i).padStart(2, '0')}`, (30 + next(4000)) / 100, 1 + next(9), rules.filter(() => next(3) > 0)]))
      const result = allocatePromotions(lines)
      expect(result.discountCents, JSON.stringify(lines)).toBeGreaterThanOrEqual(previousCents(lines))
      expectValid(lines, result)
      for (const rule of rules) {
        if ('type' in rule || rule.maxApplications === null) continue
        const units = result.used.reduce((sum, used) => sum + (used.campaignId === rule.campaignId ? used.units : 0), 0)
        expect(units).toBeLessThanOrEqual(rule.maxApplications * (rule.buyQuantity + rule.getQuantity))
      }
      expect(split([...lines].reverse())).toEqual(split(lines))
    }
  }, 60_000)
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

  // Took 10 s and more before the work was limited; the default timeout of a test is 5 s.
  it.each([
    ['300 products × 20, 40 overlapping 2+1 that apply once', 300, 20, 40, () => gift('', 2, 1, { maxApplications: 1 })],
    ['500 products × 1000, 200 different gifts', 500, 1000, 200, (i: number) => gift('', 1 + i % 19, 1 + i % 7, { maxApplications: i % 3 ? 1 + i : null, giftMechanic: i % 5 === 4 ? 'same_product' : 'cheapest' })],
  ])('answers quickly for %s', (_, products, quantity, campaigns, rule) => {
    const rules = Array.from({ length: campaigns }, (_, i) => ({ ...rule(i), campaignId: `g${i}` }))
    const lines = cart(...Array.from({ length: products }, (_, i): [string, number, number, PromotionRule[]] => [`k${i}`, (5000 - i * 10) / 100, quantity, rules]))
    let result = allocatePromotions(lines)
    for (let run = 0; run < 4; run += 1) result = allocatePromotions(lines)
    expectValid(lines, result)
    expect(result.discountCents).toBeGreaterThan(0)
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
