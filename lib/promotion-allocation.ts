import { calculateBuyXGetY, limitGroups, type BuyXGetYRule, type BuyXGetYSettings } from '@/lib/buy-x-get-y'
import { PricingComplexityError } from '@/lib/cart-limits'
import { splitDiscount } from '@/lib/discount-split'
import { calculateDiscount } from '@/lib/promo-codes'
import { toCents } from '@/lib/second-item-discount'

/**
 * Decides which campaign every unit of a cart takes part in, so that campaigns on different
 * products add up and no unit gets two discounts. Pure; the caller decides which campaigns cover a
 * line. The cart, orders, staff edits and returns all use it.
 *
 * A campaign is either a percentage on single units or takes whole groups of units: a pair of a
 * second-item campaign, X+Y units of a gift campaign. All units of a group are used up, paid ones
 * too. Inside a campaign its own rule is unchanged: its units are sorted by price, cut into
 * groups, and the cheapest units of every group are discounted.
 *
 * Several allowed allocations are priced, and the one with the largest discount in whole cents
 * wins:
 *  - the full search (`search`), when the cart fits into MAX_WORK;
 *  - otherwise campaign by campaign, the most valuable first (`greedy`), then two campaigns at a
 *    time (`improve`);
 *  - always the calculation used before campaigns added up (`previousAllocations`, every single
 *    percentage in `choosePercents`), so the discount is never below it.
 * The optional search and rounding tables share the deterministic step budget. New quotes
 * require affordable, stable rounding of the lower bound; historical recalculation retains
 * the original legacy allocation when its optional rounding table is too large.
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
  /** Decides between campaigns that bring the same, like in BuyXGetYRule. */
  createdAt?: string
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
 * Elementary steps shared by the search and rounding tables. Mandatory preparation and
 * legacy campaign comparisons are bounded separately by the public pricing envelope.
 */
export const MAX_WORK = 4_000_000

type Line = {
  index: number
  key: string
  unitCents: number
  price: number
  quantity: number
  /** The largest first. */
  percents: PromotionTerm[]
  /** Value of a unit outside every group, in cents × percent like every value of the search. */
  plain: number
}
type GroupCampaign = {
  id: string
  settings: BuyXGetYSettings
  gift: boolean
  /** What a discounted unit brings, in percent of its price. */
  weight: number
  size: number
  limit: number
  /** Lines whose units form groups together: all lines, or one product of a same_product campaign. */
  pools: number[][]
}
/** Lines of a pool with at least one complete group. */
type Pool = { campaign: GroupCampaign; lines: number[]; limited: boolean }
/** Units per line that a campaign may form its groups of. */
type Assignment = Map<GroupCampaign, number[]>
type Work = { left: number }

const isGift = (rule: PromotionRule): rule is BuyXGetYRule => !('type' in rule)
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
/** The order in which campaigns were created; it decided between equal ones before they added up. */
const byCreation = (a: PromotionRule, b: PromotionRule): number =>
  (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.campaignId.localeCompare(b.campaignId)

function spend(work: Work, steps: number): boolean {
  if (!(steps <= work.left)) return false
  work.left -= steps
  return true
}

function toGroupCampaign(rule: PromotionRule, lines: readonly Line[], covers: (line: Line) => boolean): GroupCampaign {
  const settings: BuyXGetYSettings = isGift(rule) ? rule : { giftMechanic: 'cheapest', buyQuantity: 1, getQuantity: 1, maxApplications: rule.maxPairs }
  const byKey = new Map<string, number[]>()
  lines.forEach((line, position) => {
    if (!covers(line)) return
    const key = settings.giftMechanic === 'same_product' ? line.key : ''
    const pool = byKey.get(key)
    if (pool) pool.push(position)
    else byKey.set(key, [position])
  })
  return {
    id: rule.campaignId,
    settings,
    gift: isGift(rule),
    weight: isGift(rule) ? 100 : rule.percent,
    size: settings.buyQuantity + settings.getQuantity,
    limit: settings.maxApplications ?? Number.POSITIVE_INFINITY,
    pools: [...byKey.values()],
  }
}

/**
 * The rule of a campaign (calculateBuyXGetY) on plain numbers: `visit` gets the units of every line
 * inside complete groups and how many of them are discounted.
 */
function applyRule(
  campaign: GroupCampaign,
  lines: readonly Line[],
  units: readonly number[],
  visit: (position: number, used: number, discounted: number) => void,
): void {
  const { pools, size, limit, settings } = campaign
  const { buyQuantity, getQuantity } = settings
  const discountedBefore = (unit: number) => Math.floor(unit / size) * getQuantity + Math.max(0, unit % size - buyQuantity)
  let groups = pools.map((pool) => {
    let sum = 0
    for (const position of pool) sum += units[position]
    return Math.floor(sum / size)
  })
  if (groups.reduce((sum, count) => sum + count, 0) > limit) {
    groups = limitGroups(pools.map((pool, i) => ({
      groups: groups[i],
      lines: pool.map((position) => ({ quantity: units[position], unitCents: lines[position].unitCents })),
    })), settings)
  }
  for (let i = 0; i < pools.length; i += 1) {
    const end = groups[i] * size
    let start = 0
    for (const position of pools[i]) {
      if (start >= end) break
      const used = Math.min(units[position], end - start)
      if (used <= 0) continue
      visit(position, used, discountedBefore(start + used) - discountedBefore(start))
      start += used
    }
  }
}

/** Pools with a complete group, split into parts that share no line and no limit. */
function splitIndependent(campaigns: readonly GroupCampaign[], units: readonly number[]): Pool[][] {
  const pools = campaigns.flatMap((campaign) => {
    const complete = campaign.pools.flatMap((pool) => {
      const lines = pool.filter((position) => units[position] > 0)
      const groups = Math.floor(lines.reduce((sum, position) => sum + units[position], 0) / campaign.size)
      return groups > 0 ? [{ lines, groups }] : []
    })
    // A limit that the cart cannot reach does not have to be searched.
    const limited = complete.reduce((sum, { groups }) => sum + groups, 0) > campaign.limit
    return complete.map(({ lines }): Pool => ({ campaign, lines, limited }))
  })
  const parent = units.map((_, position) => position)
  const root = (position: number): number => {
    while (parent[position] !== position) {
      parent[position] = parent[parent[position]]
      position = parent[position]
    }
    return position
  }
  const join = (a: number, b: number) => { parent[root(a)] = root(b) }
  const limits = new Map<GroupCampaign, number>()
  for (const { campaign, lines, limited } of pools) {
    for (const position of lines) join(position, lines[0])
    if (!limited) continue
    join(lines[0], limits.get(campaign) ?? lines[0])
    limits.set(campaign, lines[0])
  }
  const parts = new Map<number, Pool[]>()
  for (const pool of pools) {
    const part = parts.get(root(pool.lines[0]))
    if (part) part.push(pool)
    else parts.set(root(pool.lines[0]), [pool])
  }
  return [...parts.values()]
}

/**
 * Full search over units sorted by price. A unit goes to a pool or stays outside. The state is the
 * number of units in the open group of every pool, plus the used applications of limited
 * campaigns; a unit at a position past X brings the discount. As units come by descending price,
 * this is exactly the rule of the campaign applied to the units it gets.
 * Null when there is not enough work left for it.
 */
function search(pools: readonly Pool[], lines: readonly Line[], units: readonly number[], work: Work): Assignment | null {
  const optionsOf = new Map<number, Pool[]>()
  for (const pool of pools) {
    for (const position of pool.lines) {
      const options = optionsOf.get(position)
      if (options) options.push(pool)
      else optionsOf.set(position, [pool])
    }
  }
  // Every campaign of one line multiplies the states at least by two.
  for (const options of optionsOf.values()) if (2 ** options.length > work.left) return null
  const positions = [...optionsOf.keys()].sort((a, b) => a - b)

  // Pools that are never open at the same time share a digit of the state.
  const digits: Array<{ radix: number; end: number }> = []
  const digitOf = new Map<Pool, number>()
  for (const pool of [...pools].sort((a, b) => a.lines[0] - b.lines[0])) {
    let digit = digits.findIndex((entry) => entry.end < pool.lines[0])
    if (digit < 0) digit = digits.push({ radix: 0, end: -1 }) - 1
    digits[digit] = { radix: Math.max(digits[digit].radix, pool.campaign.size), end: pool.lines[pool.lines.length - 1] }
    digitOf.set(pool, digit)
  }
  const limits = [...new Set(pools.flatMap((pool) => (pool.limited ? [pool.campaign] : [])))]
  const strides: number[] = []
  let states = 1
  for (const radix of [...digits.map((digit) => digit.radix), ...limits.map((campaign) => campaign.limit + 1)]) {
    strides.push(states)
    states *= radix
  }
  if (states > work.left) return null

  // Equal units of a line: beyond a bounded number all of them go to the option that brings most
  // per unit, because any n groups of size m can be exchanged for m of its groups of size n.
  const perUnit = ({ weight, size, settings }: GroupCampaign) => weight * settings.getQuantity / size
  const plans = positions.map((position) => {
    const options = optionsOf.get(position)!
    let best = { pool: undefined as Pool | undefined, size: 1, value: lines[position].plain / lines[position].unitCents }
    for (const pool of options) {
      if (!pool.limited && perUnit(pool.campaign) > best.value) best = { pool, size: pool.campaign.size, value: perUnit(pool.campaign) }
    }
    const others = options.reduce((sum, pool) => {
      if (pool === best.pool) return sum
      const limit = pool.limited ? pool.campaign.limit * pool.campaign.size : Number.POSITIVE_INFINITY
      return sum + (perUnit(pool.campaign) > best.value ? limit : Math.min(limit, best.size * pool.campaign.size))
    }, best.size)
    const bulk = Math.max(0, Math.floor((units[position] - others) / best.size)) * best.size
    return { position, options, best: best.pool, bulk, count: units[position] - bulk }
  })
  if (!spend(work, plans.reduce((sum, plan) => sum + plan.count * (plan.options.length + 1), 2 * pools.length) * states)) return null

  // Per state: the next state (-1: the limit is used up) and whether the unit is discounted.
  // Pools with the same digit and rule share a table.
  const tables = new Map<string, { target: Int32Array; discounted: Uint8Array }>()
  const tableOf = (pool: Pool) => {
    const { size, limit, settings } = pool.campaign
    const digit = digitOf.get(pool)!
    const limitDigit = pool.limited ? digits.length + limits.indexOf(pool.campaign) : -1
    const id = `${digit} ${size} ${settings.buyQuantity} ${limitDigit}`
    const known = tables.get(id)
    if (known) return known
    const table = { target: new Int32Array(states).fill(-1), discounted: new Uint8Array(states) }
    for (let state = 0; state < states; state += 1) {
      const taken = Math.floor(state / strides[digit]) % digits[digit].radix
      table.discounted[state] = taken >= settings.buyQuantity ? 1 : 0
      if (taken + 1 < size) table.target[state] = state + strides[digit]
      if (taken + 1 !== size) continue
      const closed = state - taken * strides[digit]
      if (!pool.limited) table.target[state] = closed
      else if (Math.floor(state / strides[limitDigit]) % (limit + 1) < limit) table.target[state] = closed + strides[limitDigit]
    }
    tables.set(id, table)
    return table
  }

  let values = new Float64Array(states).fill(-1)
  let nextValues = new Float64Array(states)
  values[0] = 0
  const choices: Uint8Array[] = []
  for (const { position, options, count } of plans) {
    const { plain, unitCents } = lines[position]
    const moves = options.map((pool) => ({ ...tableOf(pool), discount: unitCents * pool.campaign.weight }))
    for (let unit = 0; unit < count; unit += 1) {
      const choice = new Uint8Array(states)
      for (let state = 0; state < states; state += 1) nextValues[state] = values[state] < 0 ? -1 : values[state] + plain
      for (let move = 0; move < moves.length; move += 1) {
        const { target, discounted, discount } = moves[move]
        for (let state = 0; state < states; state += 1) {
          const next = target[state]
          if (values[state] < 0 || next < 0) continue
          const value = values[state] + discounted[state] * discount
          if (value > nextValues[next]) {
            nextValues[next] = value
            choice[next] = move + 1
          }
        }
      }
      choices.push(choice);
      [values, nextValues] = [nextValues, values]
    }
    // An incomplete group gives nothing, so such units are better left outside.
    for (const pool of options) {
      if (pool.lines[pool.lines.length - 1] !== position) continue
      const digit = digitOf.get(pool)!
      for (let state = 0; state < states; state += 1) {
        if (Math.floor(state / strides[digit]) % digits[digit].radix !== 0) values[state] = -1
      }
    }
  }

  const result: Assignment = new Map()
  const take = (campaign: GroupCampaign, position: number, count: number) => {
    const row = result.get(campaign) ?? lines.map(() => 0)
    row[position] += count
    result.set(campaign, row)
  }
  let state = values.reduce((top, value, index) => (value > values[top] ? index : top), 0)
  let step = choices.length
  for (const { position, options, best, bulk, count } of [...plans].reverse()) {
    if (best && bulk > 0) take(best.campaign, position, bulk)
    for (let unit = 0; unit < count; unit += 1) {
      step -= 1
      const choice = choices[step][state]
      if (choice === 0) continue
      const pool = options[choice - 1]
      take(pool.campaign, position, 1)
      const digit = digitOf.get(pool)!
      if (Math.floor(state / strides[digit]) % digits[digit].radix > 0) state -= strides[digit]
      else state += (pool.campaign.size - 1) * strides[digit] - (pool.limited ? strides[digits.length + limits.indexOf(pool.campaign)] : 0)
    }
  }
  return result
}

/** What an assignment brings before rounding, in cents × percent. */
function worth(assigned: Assignment, lines: readonly Line[], units: readonly number[]): number {
  const left = [...units]
  let value = 0
  for (const [campaign, taken] of assigned) {
    applyRule(campaign, lines, taken, (position, used, discounted) => {
      value += discounted * lines[position].unitCents * campaign.weight
      left[position] -= used
    })
  }
  return left.reduce((sum, count, position) => sum + count * lines[position].plain, value)
}

type Measured = { gain: number; taken: number[] | null }

/**
 * Takes campaigns one by one: the one with the largest gain gets its units, the others what is
 * left. A gain is measured again only when it can decide, as fewer units never bring more.
 * `measure` returns null when there is no work left; what has been assigned so far stays valid.
 */
function oneByOne(
  campaigns: readonly GroupCampaign[],
  lines: readonly Line[],
  units: readonly number[],
  measure: (campaign: GroupCampaign, left: readonly number[]) => Measured | null,
  wholeLines: boolean,
): Assignment {
  const result: Assignment = new Map()
  const left = [...units]
  let waiting = campaigns.map((campaign) => ({ campaign, fresh: false, measured: { gain: Number.POSITIVE_INFINITY, taken: null } as Measured }))
  while (waiting.length > 0) {
    const top = waiting.reduce((best, entry) => (entry.measured.gain > best.measured.gain ? entry : best))
    if (top.measured.gain <= 0) break
    if (!top.fresh) {
      const measured = measure(top.campaign, left)
      if (!measured) break
      top.measured = measured
      top.fresh = true
      continue
    }
    const taken = top.measured.taken ?? lines.map(() => 0)
    if (!top.measured.taken) applyRule(top.campaign, lines, left, (position, used) => { taken[position] = used })
    result.set(top.campaign, taken)
    taken.forEach((count, position) => { left[position] = wholeLines && count > 0 ? 0 : left[position] - count })
    waiting = waiting.filter((entry) => entry !== top)
    for (const entry of waiting) entry.fresh = false
  }
  return result
}

/**
 * Unit by unit and next to the percentages, as long as there is work left. `perUnit` starts with
 * the campaigns that bring most per unit they use up, not with those that bring most in total.
 */
function greedy(campaigns: readonly GroupCampaign[], lines: readonly Line[], units: readonly number[], work: Work, perUnit: boolean): Assignment {
  return oneByOne(campaigns, lines, units, (campaign, left) => {
    if (!spend(work, campaign.pools.reduce((sum, pool) => sum + pool.length, 0))) return null
    // With a percentage on the same units it can be better to leave the expensive ones to it.
    if (campaign.pools.some((pool) => pool.some((position) => left[position] > 0 && lines[position].plain > 0))) {
      const parts = splitIndependent([campaign], left).map((pools) => search(pools, lines, left, work))
      if (parts.every((part) => part !== null)) {
        const taken = lines.map((_, position) => parts.reduce((sum, part) => sum + (part.get(campaign)?.[position] ?? 0), 0))
        const gain = worth(new Map([[campaign, taken]]), lines, left) - worth(new Map(), lines, left)
        return { gain: perUnit ? gain / Math.max(1, taken.reduce((sum, count) => sum + count, 0)) : gain, taken }
      }
    }
    let gain = 0
    let units = 0
    applyRule(campaign, lines, left, (position, used, discounted) => {
      gain += discounted * lines[position].unitCents * campaign.weight - used * lines[position].plain
      units += used
    })
    return { gain: perUnit ? gain / Math.max(1, units) : gain, taken: null }
  }, false)
}

/**
 * The two allocations of groups that were possible before campaigns added up: gift campaigns by
 * value, and second-item campaigns one after another. Whole lines were given away, not units.
 */
function previousAllocations(campaigns: readonly GroupCampaign[], lines: readonly Line[]): Assignment[] {
  const units = lines.map((line) => line.quantity)
  const gifts = oneByOne(campaigns.filter((campaign) => campaign.gift), lines, units, (campaign, left) => {
    let gain = 0
    applyRule(campaign, lines, left, (position, _, discounted) => { gain += discounted * lines[position].unitCents })
    return { gain, taken: null }
  }, true)
  const pairs: Assignment = new Map()
  const left = [...units]
  for (const campaign of campaigns) {
    if (campaign.gift) continue
    const row = lines.map(() => 0)
    for (const position of campaign.pools.flat()) {
      row[position] = left[position]
      left[position] = 0
    }
    pairs.set(campaign, row)
  }
  return [gifts, pairs]
}

/** Units every group campaign takes from every line, every independent part of the cart on its own. */
function assignGroups(campaigns: readonly GroupCampaign[], lines: readonly Line[], previous: readonly Assignment[], work: Work): Assignment {
  const units = lines.map((line) => line.quantity)
  const assigned: Assignment = new Map()
  for (const pools of splitIndependent(campaigns, units)) {
    const found = search(pools, lines, units, work) ?? approximate(pools, lines, units, previous, work)
    for (const [campaign, row] of found) {
      const before = assigned.get(campaign)
      assigned.set(campaign, before ? before.map((count, position) => count + row[position]) : row)
    }
  }
  return assigned
}

/** The best of the affordable allocations for a part that is too large for a full search. */
function approximate(pools: readonly Pool[], lines: readonly Line[], units: readonly number[], previous: readonly Assignment[], work: Work): Assignment {
  // Other lines of the same campaigns belong to another part of the cart.
  const own = new Set(pools.flatMap((pool) => pool.lines))
  const onlyOwn = (row: readonly number[]) => row.map((count, position) => (own.has(position) ? count : 0))
  const part = onlyOwn(units)
  const campaigns = [...new Set(pools.map((pool) => pool.campaign))]
  const candidates: Assignment[] = [
    greedy(campaigns, lines, part, work, false),
    greedy(campaigns, lines, part, work, true),
    ...previous.map((assignment) => new Map([...assignment].map(([campaign, row]) => [campaign, onlyOwn(row)]))),
  ]
  // Often a few campaigns do all the work, and those alone are small enough for a full search.
  const useful = new Set(candidates.flatMap((candidate) => [...candidate].flatMap(([campaign, row]) => (row.some((count) => count > 0) ? [campaign] : []))))
  const narrowed = useful.size < campaigns.length ? search(pools.filter((pool) => useful.has(pool.campaign)), lines, part, work) : null
  if (narrowed) candidates.unshift(narrowed)
  const values = candidates.map((candidate) => worth(candidate, lines, part))
  return improve(candidates[values.indexOf(Math.max(...values))], campaigns, lines, part, work)
}

/** Solves two campaigns at a time exactly on all units the others leave, while that brings more and there is work left. */
function improve(start: Assignment, campaigns: readonly GroupCampaign[], lines: readonly Line[], units: readonly number[], work: Work): Assignment {
  const result: Assignment = new Map(start)
  for (let better = true; better;) {
    better = false
    for (let second = 1; second < campaigns.length; second += 1) {
      for (let first = 0; first < second; first += 1) {
        // The preparation of one attempt, in steps of the search.
        if (!spend(work, 100 * lines.length)) return result
        const pair = [campaigns[first], campaigns[second]]
        const free = [...units]
        for (const [campaign, row] of result) if (!pair.includes(campaign)) row.forEach((count, position) => { free[position] -= count })
        const parts = splitIndependent(pair, free).map((pools) => search(pools, lines, free, work))
        if (parts.some((part) => part === null)) continue
        const rows = pair.map((campaign) => lines.map((_, position) => parts.reduce((sum, part) => sum + (part!.get(campaign)?.[position] ?? 0), 0)))
        const before = new Map(pair.map((campaign) => [campaign, result.get(campaign) ?? lines.map(() => 0)]))
        const after = new Map(pair.map((campaign, i) => [campaign, rows[i]]))
        if (worth(after, lines, free) <= worth(before, lines, free)) continue
        for (const [campaign, row] of after) result.set(campaign, row)
        better = true
      }
    }
  }
  return result
}

const percentCents = (amount: number, term: PromotionTerm): number => toCents(calculateDiscount(amount / 100, term.percent))

/**
 * The percentage of every line for its units outside the groups. A campaign is rounded once for
 * all its lines, so the largest percentages are only the start: every campaign is also tried on
 * all its lines, as if it were alone, and lines are moved while that brings a cent.
 */
function choosePercents(lines: readonly Line[], left: readonly number[]): Array<PromotionTerm | undefined> {
  const amounts = lines.map((line, position) => line.unitCents * left[position])
  const largest = lines.map((line): PromotionTerm | undefined => line.percents[0])
  const open = lines.flatMap((line, position) => (line.percents.length > 1 && amounts[position] > 0 ? [position] : []))
  if (open.length === 0) return largest

  const totalsOf = (chosen: ReadonlyArray<PromotionTerm | undefined>) => {
    const totals = new Map<PromotionTerm, number>()
    chosen.forEach((term, position) => { if (term) totals.set(term, (totals.get(term) ?? 0) + amounts[position]) })
    return totals
  }
  const centsOf = (chosen: ReadonlyArray<PromotionTerm | undefined>) => [...totalsOf(chosen)].reduce((sum, [term, amount]) => sum + percentCents(amount, term), 0)
  let best = { chosen: largest, cents: centsOf(largest) }
  for (const term of new Set(open.flatMap((position) => lines[position].percents))) {
    const chosen = largest.map((own, position) => (lines[position].percents.includes(term) ? term : own))
    const cents = centsOf(chosen)
    if (cents > best.cents) best = { chosen, cents }
  }

  const chosen = [...best.chosen]
  const totals = totalsOf(chosen)
  for (let round = 0, moved = true; moved && round < 3; round += 1) {
    moved = false
    for (const position of open) {
      for (const term of lines[position].percents) {
        const own = chosen[position]!
        if (term === own) continue
        const from = totals.get(own)!
        const to = totals.get(term) ?? 0
        const amount = amounts[position]
        if (percentCents(from - amount, own) + percentCents(to + amount, term) <= percentCents(from, own) + percentCents(to, term)) continue
        totals.set(own, from - amount)
        totals.set(term, to + amount)
        chosen[position] = term
        moved = true
      }
    }
  }
  return chosen
}

/** Exact half-cent rounding: maximize the number of lines with an odd discounted quantity. */
function spreadHalfCents(available: readonly number[], discounted: number): number[] {
  const order = available.map((quantity, index) => ({ quantity, index })).filter(({ quantity }) => quantity > 0)
    .sort((a, b) => b.quantity % 2 - a.quantity % 2 || a.index - b.index)
  const oddCapacities = order.filter(({ quantity }) => quantity % 2 === 1).length
  const total = available.reduce((sum, quantity) => sum + quantity, 0)
  let odd = Math.min(discounted, order.length)
  if (odd % 2 !== discounted % 2) odd -= 1
  while (total - Math.abs(oddCapacities - odd) < discounted) odd -= 2
  const result = available.map(() => 0)
  for (const { index } of order.slice(0, odd)) result[index] = 1
  let left = discounted - odd
  for (const { index, quantity } of order) {
    const more = Math.min(left, 2 * Math.floor((quantity - result[index]) / 2))
    result[index] += more
    left -= more
  }
  return result
}

/**
 * Units of equal price are interchangeable, but every line of a second-item campaign is rounded on
 * its own. Hands the `discounted` units out so that the rounding is the best for the customer, which
 * also makes the discount independent of the order of the lines. Null when nothing can be gained.
 */
function spreadPairs(available: readonly number[], discounted: number, unitValue: number, work: Work): number[] | null | undefined {
  const rest = unitValue % 100
  if (rest === 0 || available.length < 2 || discounted === 0) return null
  if (rest === 50) return spreadHalfCents(available, discounted)
  const maxDiscounted = Math.min(discounted, Math.max(...available))
  const stepCount = (units: number) => Math.floor((Math.min(units, discounted) * rest + 50) / 100)
  if (stepCount(maxDiscounted) === 0) return null
  // Check before allocating either the steps or the DP tables, across all price candidates.
  // A line visits only the rounding levels that its own quantity can attain.
  const stepsOfTable = available.reduce((sum, limit) => sum + (stepCount(limit) + 2) * (discounted + 1), 0)
  if (!spend(work, stepsOfTable)) return undefined
  // Minimum units of one line that bring another cent above its whole cents per unit.
  const steps: number[] = []
  for (let units = Math.ceil(50 / rest); units <= maxDiscounted; units = Math.ceil((100 * steps.length + 50) / rest)) steps.push(units)

  let best = new Int32Array(discounted + 1)
  const taken = available.map((limit) => {
    const next = best.slice()
    const choice = new Int32Array(discounted + 1)
    for (let i = 0; i < steps.length && steps[i] <= limit; i += 1) {
      const units = steps[i]
      for (let total = units; total <= discounted; total += 1) {
        if (best[total - units] + i + 1 <= next[total]) continue
        next[total] = best[total - units] + i + 1
        choice[total] = units
      }
    }
    best = next
    return choice
  })
  const result = available.map(() => 0)
  let left = discounted
  for (let i = available.length - 1; i >= 0; i -= 1) {
    result[i] = taken[i][left]
    left -= result[i]
  }
  return result.map((units, i) => {
    const more = Math.min(left, available[i] - units)
    left -= more
    return units + more
  })
}

/** Money of an assignment: every campaign is calculated and rounded on the units it got. */
function price(lines: readonly Line[], assigned: Assignment, work: Work, legacyPairs = false, stableRounding = false): PromotionAllocation {
  const shares: PromotionShare[] = []
  const used: PromotionAllocation['used'] = []
  const left = lines.map((line) => line.quantity)
  for (const [campaign, taken] of assigned) {
    const own = lines.flatMap((line, position) => (taken[position] > 0
      ? [{ index: line.index, key: line.key, price: line.price, unitCents: line.unitCents, quantity: taken[position], position, used: 0, discounted: 0 }] : []))
    const byIndex = new Map(own.map((line) => [line.index, line]))
    // The pre-stage-3 second-item calculation broke equal-price ties by original line index.
    // Keep that real allocation as a lower bound even if rounding optimization is too expensive.
    const result = calculateBuyXGetY(campaign.settings, legacyPairs && !stableRounding && !campaign.gift
      ? own.map((line) => ({ ...line, key: String(line.index).padStart(16, '0') })) : own)
    for (const { index, units } of result.used) byIndex.get(index)!.used = units
    for (const { index, discountedUnits } of result.lines) byIndex.get(index)!.discounted = discountedUnits

    // Half up per line, in integers.
    const cents = (unitCents: number, units: number) => Math.floor((unitCents * units * campaign.weight + 50) / 100)
    for (let start = 0, end = 0; start < own.length; start = end) {
      const { unitCents } = own[start]
      while (end < own.length && own[end].unitCents === unitCents) end += 1
      const equal = own.slice(start, end)
      const spread = spreadPairs(equal.map((line) => line.quantity), equal.reduce((sum, line) => sum + line.discounted, 0), unitCents * campaign.weight, work)
      // A new quote must be independent of line order. Historical recalculation can always fall
      // back to the real legacy allocation, keeping its financial lower bound.
      if (spread === undefined && legacyPairs && stableRounding) throw new PricingComplexityError()
      const total = (units: readonly number[]) => units.reduce((sum, count) => sum + cents(unitCents, count), 0)
      if (!spread || total(spread) <= total(equal.map((line) => line.discounted))) continue
      let paid = equal.reduce((sum, line) => sum + line.used - line.discounted, 0)
      equal.forEach((line, i) => {
        const more = Math.min(paid, line.quantity - spread[i])
        paid -= more
        line.discounted = spread[i]
        line.used = spread[i] + more
      })
    }
    for (const line of own) {
      if (line.used === 0) continue
      left[line.position] -= line.used
      used.push({ index: line.index, campaignId: campaign.id, units: line.used })
      shares.push({ index: line.index, campaignId: campaign.id, discountedUnits: line.discounted, discountCents: cents(line.unitCents, line.discounted) })
    }
  }

  const chosen = choosePercents(lines, left)
  for (const term of new Set(chosen)) {
    if (!term) continue
    const own = lines.flatMap((line, position) => (chosen[position] === term && left[position] > 0 ? [{ index: line.index, price: line.price, unitCents: line.unitCents, quantity: left[position] }] : []))
    const amount = own.reduce((sum, line) => sum + line.unitCents * line.quantity, 0)
    const split = splitDiscount(percentCents(amount, term) / 100, own, own.map((_, position) => position)) ?? []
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

/** `subtotalCents`: the order value that minimum order amounts are compared with.
 * `stableRounding`: a new quote must be invariant to line order, even at the work limit.
 * Historical recalculation can use its original line order when the rounding table is unaffordable.
 */
export function allocatePromotions(
  input: readonly PromotionLine[],
  subtotalCents = input.reduce((sum, line) => sum + toCents(line.price) * line.quantity, 0),
  stableRounding = false,
): PromotionAllocation {
  const rules = new Map<string, PromotionRule>()
  for (const line of input) {
    for (const rule of line.rules) {
      if (!rules.has(rule.campaignId) && subtotalCents >= toCents(rule.minOrderAmount)) rules.set(rule.campaignId, rule)
    }
  }
  // Fixed orders of campaigns and lines, so that neither the list of campaigns nor the cart matters.
  const ordered = [...rules.values()].sort(byCreation)
  const percentages = ordered.filter((rule): rule is PromotionTerm => !isGift(rule) && rule.type === 'percent' && rule.percent > 0)
    .sort((a, b) => b.percent - a.percent || compare(a.campaignId, b.campaignId))
  const coveredBy = new Map<number, Set<string>>()
  const lines = input.flatMap((line): Line[] => {
    const unitCents = toCents(line.price)
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || unitCents <= 0) return []
    const ids = new Set(line.rules.map((rule) => rule.campaignId))
    coveredBy.set(line.index, ids)
    const percents = percentages.filter((rule) => ids.has(rule.campaignId))
    return [{ index: line.index, key: line.key, unitCents, price: line.price, quantity: line.quantity, percents, plain: unitCents * (percents[0]?.percent ?? 0) }]
  }).sort((a, b) => b.unitCents - a.unitCents || compare(a.key, b.key) || a.quantity - b.quantity || a.index - b.index)
  const campaigns = ordered.filter((rule) => isGift(rule) || rule.type === 'second_item')
    .map((rule) => toGroupCampaign(rule, lines, (line) => coveredBy.get(line.index)!.has(rule.campaignId)))

  const work = { left: MAX_WORK }
  const plain = price(lines, new Map(), work)
  if (campaigns.length === 0) return plain
  const previous = previousAllocations(campaigns, lines)
  // Price the guaranteed lower bound before optional searches consume the shared budget.
  const legacyPairs = price(lines, previous[1], work, true, stableRounding)
  const legacyGifts = price(lines, previous[0], work)
  const combined = price(lines, assignGroups(campaigns, lines, previous, work), work)
  // Only a real gain is worth a group: otherwise the units keep their simpler percentage.
  return [combined, legacyGifts, legacyPairs]
    .reduce((best, result) => (result.discountCents > best.discountCents ? result : best), plain)
}
