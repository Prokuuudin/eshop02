import { calculateBuyXGetY, type BuyXGetYRule, type BuyXGetYSettings } from '@/lib/buy-x-get-y'
import { splitDiscount } from '@/lib/discount-split'
import { calculateDiscount } from '@/lib/promo-codes'
import { toCents } from '@/lib/second-item-discount'

/**
 * Decides which campaign every unit of a cart takes part in, so that campaigns on different
 * products add up, no unit gets two discounts and the customer pays the least. Pure; the caller
 * decides which campaigns cover a line. The cart, orders, staff edits and returns all use it.
 *
 * A campaign is either a percentage on single units or takes whole groups of units: a pair of a
 * second-item campaign, X+Y units of a gift campaign. All units of a group are used up, paid ones
 * too. Inside a campaign its own rule is unchanged: its units are sorted by price, cut into
 * groups, and the cheapest units of every group are discounted.
 */

/**
 * Conditions of a percentage or second-item campaign, stored with an order like BuyXGetYRule.
 * A type literal so that it stays assignable to Prisma Json.
 */
export type PromotionTerm = {
  type: 'percent' | 'second_item'
  campaignId: string
  name?: string
  percent: number
  /** second_item only; null/undefined: no limit on the pairs per order. */
  maxPairs?: number | null
  minOrderAmount: number
}

export type PromotionRule = BuyXGetYRule | PromotionTerm

export type PromotionLine = {
  index: number
  /** Identity of the product with its variant, see buyXGetYGroupKey. */
  key: string
  quantity: number
  /** Authoritative unit price, euros. */
  price: number
  /** Campaigns that cover the line. */
  rules: readonly PromotionRule[]
}

export type PromotionShare = { index: number; campaignId: string; discountedUnits: number; discountCents: number }

export type PromotionAllocation = {
  discountCents: number
  /** Sorted by line; a line has one entry per campaign that discounts it. */
  lines: PromotionShare[]
  /** Campaigns that bring a discount, the most valuable first. */
  campaignIds: string[]
  /** Units every campaign takes, the paid units of its groups included. */
  used: Array<{ index: number; campaignId: string; units: number }>
}

/**
 * Limit of the full search in elementary steps, some tens of milliseconds. Larger overlaps are
 * solved campaign by campaign, so the time of a request stays bounded whatever is in the cart.
 */
export const MAX_SEARCH_STEPS = 4_000_000

type Line = { index: number; key: string; unitCents: number; price: number; quantity: number; percent?: PromotionTerm; groups: GroupCampaign[] }
/** `weight`: what a discounted unit brings, in percent of its price. */
type GroupCampaign = { id: string; settings: BuyXGetYSettings; weight: number }
/** Units that form groups together: all lines of a campaign, or one product of a same_product campaign. */
type Pool = { campaign: GroupCampaign; size: number; lines: number[]; limited: boolean }
/** Units per pool and line. */
type Solution = { value: number; units: number[][] }
type Budget = { steps: number }

const isGift = (rule: PromotionRule): rule is BuyXGetYRule => !('type' in rule)
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const groupSize = ({ buyQuantity, getQuantity }: BuyXGetYSettings): number => buyQuantity + getQuantity
/** Value of a unit outside every group, in cents × percent like every value of the search. */
const plainValue = (line: Line): number => line.unitCents * (line.percent?.percent ?? 0)

function toGroupCampaign(rule: PromotionRule): GroupCampaign {
  return isGift(rule)
    ? { id: rule.campaignId, weight: 100, settings: rule }
    : { id: rule.campaignId, weight: rule.percent, settings: { giftMechanic: 'cheapest', buyQuantity: 1, getQuantity: 1, maxApplications: rule.maxPairs } }
}

/** Pools with at least one complete group in the given units. */
function buildPools(campaigns: readonly GroupCampaign[], lines: readonly Line[], units: readonly number[]): Pool[] {
  return campaigns.flatMap((campaign) => {
    const byKey = new Map<string, number[]>()
    lines.forEach((line, position) => {
      if (units[position] <= 0 || !line.groups.includes(campaign)) return
      const key = campaign.settings.giftMechanic === 'same_product' ? line.key : ''
      byKey.set(key, [...byKey.get(key) ?? [], position])
    })
    const size = groupSize(campaign.settings)
    const groups = (positions: number[]) => Math.floor(positions.reduce((sum, position) => sum + units[position], 0) / size)
    const pools = [...byKey.values()].filter((positions) => groups(positions) > 0)
    // A limit that the cart cannot reach does not have to be searched.
    const limited = pools.reduce((sum, positions) => sum + groups(positions), 0) > (campaign.settings.maxApplications ?? Number.POSITIVE_INFINITY)
    return pools.map((positions) => ({ campaign, size, lines: positions, limited }))
  })
}

/** Pools that share no line and no limit are independent and searched separately. */
function splitIndependent(pools: readonly Pool[]): Pool[][] {
  const parts: Pool[][] = []
  for (const pool of pools) {
    const linked = parts.filter((part) => part.some((other) =>
      (pool.limited && other.campaign === pool.campaign) || other.lines.some((position) => pool.lines.includes(position))))
    for (const part of linked) parts.splice(parts.indexOf(part), 1)
    parts.push([...linked.flat(), pool])
  }
  return parts
}

/**
 * Full search over units sorted by price. A unit goes to a pool or stays outside. The state is the
 * number of units in the open group of every pool, plus the used applications of limited
 * campaigns; a unit at a position past X brings the discount. As units come by descending price,
 * this is exactly the rule of the campaign applied to the units it gets.
 * Null when the search would take more steps than the budget has left.
 */
function search(pools: readonly Pool[], lines: readonly Line[], units: readonly number[], budget: Budget): Solution | null {
  const positions = [...new Set(pools.flatMap((pool) => pool.lines))].sort((a, b) => a - b)

  // Pools that are never open at the same time share a digit of the state.
  const digits: Array<{ radix: number; end: number }> = []
  const digitOf = new Map<Pool, number>()
  for (const pool of [...pools].sort((a, b) => a.lines[0] - b.lines[0])) {
    let digit = digits.findIndex((entry) => entry.end < pool.lines[0])
    if (digit < 0) digit = digits.push({ radix: 0, end: -1 }) - 1
    digits[digit] = { radix: Math.max(digits[digit].radix, pool.size), end: pool.lines[pool.lines.length - 1] }
    digitOf.set(pool, digit)
  }
  const limits = [...new Set(pools.flatMap((pool) => (pool.limited ? [pool.campaign] : [])))]
  const strides: number[] = []
  let states = 1
  for (const radix of [...digits.map((digit) => digit.radix), ...limits.map((campaign) => campaign.settings.maxApplications! + 1)]) {
    strides.push(states)
    states *= radix
  }

  // Equal units of a line: beyond a bounded number all of them go to the option that brings most
  // per unit, because any n groups of size m can be exchanged for m of its groups of size n.
  const plans = positions.map((position) => {
    const options = pools.flatMap((pool, index) => (pool.lines.includes(position) ? [{ index, pool }] : []))
    const perUnit = ({ campaign, size }: Pool) => campaign.weight * campaign.settings.getQuantity / size
    let best = { pool: undefined as Pool | undefined, size: 1, value: lines[position].percent?.percent ?? 0 }
    for (const { pool } of options) {
      if (!pool.limited && perUnit(pool) > best.value) best = { pool, size: pool.size, value: perUnit(pool) }
    }
    const others = options.reduce((sum, { pool }) => {
      if (pool === best.pool) return sum
      const limit = pool.limited ? pool.campaign.settings.maxApplications! * pool.size : Number.POSITIVE_INFINITY
      return sum + (perUnit(pool) > best.value ? limit : Math.min(limit, best.size * pool.size))
    }, best.size)
    const bulk = Math.max(0, Math.floor((units[position] - others) / best.size)) * best.size
    return { position, options, best: best.pool, bulk, count: units[position] - bulk }
  })

  const steps = plans.reduce((sum, plan) => sum + plan.count * (plan.options.length + 1), 0) * states
  if (!(steps <= budget.steps) || pools.length > 250) return null
  budget.steps -= steps

  let values = new Float64Array(states).fill(-1)
  let nextValues = new Float64Array(states)
  values[0] = 0
  const choices: Uint8Array[] = []
  let bulkValue = 0
  for (const { position, options, best, bulk, count } of plans) {
    const line = lines[position]
    const plain = plainValue(line)
    bulkValue += best ? bulk / best.size * best.campaign.settings.getQuantity * line.unitCents * best.campaign.weight : bulk * plain
    const moves = options.map(({ index, pool }) => ({
      choice: index + 1, size: pool.size, buy: pool.campaign.settings.buyQuantity, discount: line.unitCents * pool.campaign.weight,
      stride: strides[digitOf.get(pool)!], radix: digits[digitOf.get(pool)!].radix,
      limitStride: pool.limited ? strides[digits.length + limits.indexOf(pool.campaign)] : 0, limit: pool.campaign.settings.maxApplications ?? 0,
    }))
    for (let unit = 0; unit < count; unit += 1) {
      nextValues.fill(-1)
      const choice = new Uint8Array(states)
      for (let state = 0; state < states; state += 1) {
        const value = values[state]
        if (value < 0) continue
        if (value + plain > nextValues[state]) {
          nextValues[state] = value + plain
          choice[state] = 0
        }
        for (const move of moves) {
          const taken = Math.floor(state / move.stride) % move.radix
          let target = state + move.stride
          if (taken + 1 === move.size) {
            target = state - taken * move.stride
            if (move.limitStride > 0) {
              if (Math.floor(state / move.limitStride) % (move.limit + 1) === move.limit) continue
              target += move.limitStride
            }
          }
          const total = taken >= move.buy ? value + move.discount : value
          if (total > nextValues[target]) {
            nextValues[target] = total
            choice[target] = move.choice
          }
        }
      }
      choices.push(choice);
      [values, nextValues] = [nextValues, values]
    }
    // An incomplete group gives nothing, so such units are better left outside.
    for (const { pool } of options) {
      if (pool.lines[pool.lines.length - 1] !== position) continue
      const digit = digitOf.get(pool)!
      for (let state = 0; state < states; state += 1) {
        if (Math.floor(state / strides[digit]) % digits[digit].radix !== 0) values[state] = -1
      }
    }
  }

  let state = values.reduce((top, value, index) => (value > values[top] ? index : top), 0)
  const solution: Solution = { value: bulkValue + values[state], units: pools.map(() => lines.map(() => 0)) }
  let step = choices.length
  for (const { position, best, bulk, count } of [...plans].reverse()) {
    if (best) solution.units[pools.indexOf(best)][position] += bulk
    for (let unit = 0; unit < count; unit += 1) {
      step -= 1
      const choice = choices[step][state]
      if (choice === 0) continue
      const pool = pools[choice - 1]
      solution.units[choice - 1][position] += 1
      const stride = strides[digitOf.get(pool)!]
      if (Math.floor(state / stride) % digits[digitOf.get(pool)!].radix > 0) state -= stride
      else state += (pool.size - 1) * stride - (pool.limited ? strides[digits.length + limits.indexOf(pool.campaign)] : 0)
    }
  }
  return solution
}

/** The rule of one campaign on all its units, without looking for a better choice of units. */
function applyWhole(pools: readonly Pool[], lines: readonly Line[], units: readonly number[]): Solution {
  const { campaign } = pools[0]
  const positions = pools.flatMap((pool) => pool.lines)
  const result = calculateBuyXGetY(campaign.settings, positions.map((position) =>
    ({ index: position, key: lines[position].key, quantity: units[position], price: lines[position].price })))
  const used = new Map(result.used.map((entry) => [entry.index, entry.units]))
  const value = result.lines.reduce((sum, entry) => sum + entry.discountCents * campaign.weight, 0)
    + positions.reduce((sum, position) => sum + (units[position] - (used.get(position) ?? 0)) * plainValue(lines[position]), 0)
  return { value, units: pools.map((pool) => lines.map((_, position) => (pool.lines.includes(position) ? used.get(position) ?? 0 : 0))) }
}

/** Campaign by campaign: the one that brings most takes its units, the others get what is left. */
function solveStepwise(pools: readonly Pool[], lines: readonly Line[], units: readonly number[], budget: Budget): Map<GroupCampaign, number[]> {
  const result = new Map<GroupCampaign, number[]>()
  // Other lines of the same campaigns belong to another, independent part of the cart.
  const own = new Set(pools.flatMap((pool) => pool.lines))
  let left = units.map((quantity, position) => (own.has(position) ? quantity : 0))
  let waiting = [...new Set(pools.map((pool) => pool.campaign))]
  while (waiting.length > 0) {
    let top: { campaign: GroupCampaign; gain: number; taken: number[] } | undefined
    for (const campaign of waiting) {
      const open = buildPools([campaign], lines, left)
      if (open.length === 0) continue
      const covered = new Set(open.flatMap((pool) => pool.lines))
      const { value, units: perPool } = search(open, lines, left, budget) ?? applyWhole(open, lines, left)
      const gain = value - [...covered].reduce((sum, position) => sum + left[position] * plainValue(lines[position]), 0)
      if (gain > (top?.gain ?? 0)) top = { campaign, gain, taken: lines.map((_, position) => perPool.reduce((sum, row) => sum + row[position], 0)) }
    }
    if (!top) break
    const { campaign, taken } = top
    result.set(campaign, taken)
    left = left.map((quantity, position) => quantity - taken[position])
    waiting = waiting.filter((other) => other !== campaign)
  }
  return result
}

/** Units every group campaign takes from every line. */
function assignGroups(campaigns: readonly GroupCampaign[], lines: readonly Line[]): Map<GroupCampaign, number[]> {
  const units = lines.map((line) => line.quantity)
  const budget: Budget = { steps: MAX_SEARCH_STEPS }
  const assigned = new Map<GroupCampaign, number[]>()
  const add = (campaign: GroupCampaign, taken: readonly number[]) => {
    const row = assigned.get(campaign) ?? lines.map(() => 0)
    assigned.set(campaign, row.map((value, position) => value + taken[position]))
  }
  for (const pools of splitIndependent(buildPools(campaigns, lines, units))) {
    const found = search(pools, lines, units, budget)
    if (!found) {
      solveStepwise(pools, lines, units, budget).forEach((taken, campaign) => add(campaign, taken))
      continue
    }
    const plain = [...new Set(pools.flatMap((pool) => pool.lines))].reduce((sum, position) => sum + units[position] * plainValue(lines[position]), 0)
    if (found.value > plain) pools.forEach((pool, index) => add(pool.campaign, found.units[index]))
  }
  return assigned
}

/** Money of an assignment: every campaign is calculated and rounded on the units it got. */
function price(lines: readonly Line[], assigned: Map<GroupCampaign, number[]>): PromotionAllocation {
  const shares: PromotionShare[] = []
  const used: PromotionAllocation['used'] = []
  const left = lines.map((line) => line.quantity)
  for (const [campaign, taken] of assigned) {
    const own = lines.flatMap((line, position) => (taken[position] > 0 ? [{ ...line, quantity: taken[position] }] : []))
    taken.forEach((units, position) => { left[position] -= units })
    used.push(...own.map(({ index, quantity }) => ({ index, campaignId: campaign.id, units: quantity })))
    for (const { index, discountedUnits, discountCents } of calculateBuyXGetY(campaign.settings, own).lines) {
      // Half up per line, in integers.
      shares.push({ index, campaignId: campaign.id, discountedUnits, discountCents: Math.floor((discountCents * campaign.weight + 50) / 100) })
    }
  }
  const terms = new Map(lines.flatMap((line) => (line.percent ? [[line.percent.campaignId, line.percent] as const] : [])))
  for (const term of terms.values()) {
    const own = lines.flatMap((line, position) => (line.percent?.campaignId === term.campaignId && left[position] > 0 ? [{ ...line, quantity: left[position] }] : []))
    const amount = own.reduce((sum, line) => sum + line.unitCents * line.quantity, 0)
    const split = splitDiscount(calculateDiscount(amount / 100, term.percent), own, own.map((_, position) => position)) ?? []
    own.forEach(({ index, quantity }, position) => {
      used.push({ index, campaignId: term.campaignId, units: quantity })
      shares.push({ index, campaignId: term.campaignId, discountedUnits: quantity, discountCents: toCents(split[position] ?? 0) })
    })
  }
  const byLine = (a: { index: number; campaignId: string }, b: { index: number; campaignId: string }) => a.index - b.index || compare(a.campaignId, b.campaignId)
  const discounted = shares.filter((share) => share.discountCents > 0).sort(byLine)
  const totals = new Map<string, number>()
  for (const share of discounted) totals.set(share.campaignId, (totals.get(share.campaignId) ?? 0) + share.discountCents)
  return {
    discountCents: discounted.reduce((sum, share) => sum + share.discountCents, 0),
    lines: discounted,
    campaignIds: [...totals].sort((a, b) => b[1] - a[1] || compare(a[0], b[0])).map(([id]) => id),
    used: used.sort(byLine),
  }
}

/** `subtotalCents`: the order value that minimum order amounts are compared with, by default all given lines. */
export function allocatePromotions(
  input: readonly PromotionLine[],
  subtotalCents = input.reduce((sum, line) => sum + toCents(line.price) * line.quantity, 0),
): PromotionAllocation {
  const rules = new Map<string, PromotionRule>()
  for (const rule of input.flatMap((line) => line.rules)) {
    if (!rules.has(rule.campaignId) && subtotalCents >= toCents(rule.minOrderAmount)) rules.set(rule.campaignId, rule)
  }
  // Fixed orders of campaigns and lines, so that neither the list of campaigns nor the cart matters.
  const groups = [...rules.values()].filter((rule) => isGift(rule) || rule.type === 'second_item')
    .sort((a, b) => Number(isGift(a)) - Number(isGift(b)) || compare(a.campaignId, b.campaignId)).map(toGroupCampaign)
  const lines = input.flatMap((line): Line[] => {
    const unitCents = toCents(line.price)
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || unitCents <= 0) return []
    const ids = new Set(line.rules.map((rule) => rule.campaignId))
    const percent = [...rules.values()].filter((rule): rule is PromotionTerm => !isGift(rule) && rule.type === 'percent' && rule.percent > 0 && ids.has(rule.campaignId))
      .sort((a, b) => b.percent - a.percent || compare(a.campaignId, b.campaignId))[0]
    return [{ index: line.index, key: line.key, unitCents, price: line.price, quantity: line.quantity, ...(percent ? { percent } : {}), groups: groups.filter((group) => ids.has(group.id)) }]
  }).sort((a, b) => b.unitCents - a.unitCents || compare(a.key, b.key) || a.quantity - b.quantity || a.index - b.index)

  const plain = price(lines, new Map())
  if (groups.length === 0) return plain
  const grouped = price(lines, assignGroups(groups, lines))
  // Only a real gain is worth a group: otherwise the units keep their simpler percentage.
  return grouped.discountCents > plain.discountCents ? grouped : plain
}
