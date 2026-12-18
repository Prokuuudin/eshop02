import { toCents, uniqueStrings } from '@/lib/second-item-discount'

/**
 * "Buy X, get Y free" campaign. Pure, like lib/second-item-discount.ts: the caller decides
 * which cart lines are eligible, this module decides which of their units are free.
 * Free units are whole units, so all money math stays in integer cents without rounding.
 */

export const BUY_X_GET_Y_TYPE = 'buy_x_get_y'
export const MAX_GROUP_PART = 99
export const MAX_APPLICATIONS = 999

/** cheapest: any eligible products form a group. same_product: one product (and variant) per group. */
export const GIFT_MECHANICS = ['cheapest', 'same_product'] as const
export type GiftMechanic = typeof GIFT_MECHANICS[number]

export type BuyXGetYSettings = {
  giftMechanic: GiftMechanic
  /** Paid units per group (X). */
  buyQuantity: number
  /** Free units per group (Y); the customer puts all X+Y units into the cart. */
  getQuantity: number
  /** null/undefined: no limit on the number of groups per order. */
  maxApplications?: number | null
}

export type BuyXGetYLine = {
  /** Index of the line in the priced item list. */
  index: number
  /** Identity of the product with its variant, see buyXGetYGroupKey. */
  key: string
  quantity: number
  /** Authoritative unit price after bulk tiers, euros. */
  price: number
}

export type BuyXGetYLineDiscount = { index: number; discountedUnits: number; discountCents: number }

export type BuyXGetYResult = {
  discountCents: number
  eligibleCents: number
  /** Complete groups the customer got the free units for. */
  applications: number
  lines: BuyXGetYLineDiscount[]
  /** Lines with at least one unit, paid or free, inside a complete group. */
  usedIndexes: number[]
}

/** One product card with one variant choice; SKUs are not unique and may be missing. */
export function buyXGetYGroupKey(productId: string, variantKey?: string): string {
  return JSON.stringify([productId, variantKey ?? ''])
}

type PricedLine = { index: number; key: string; quantity: number; unitCents: number }
type Pool = { lines: PricedLine[]; groups: number }

/** Free units of every line when the first `groups` groups of the sorted pool apply. */
function freeUnits(pool: PricedLine[], groups: number, settings: BuyXGetYSettings): BuyXGetYLineDiscount[] {
  const size = settings.buyQuantity + settings.getQuantity
  const freeBefore = (position: number): number =>
    Math.floor(position / size) * settings.getQuantity + Math.max(0, position % size - settings.buyQuantity)
  let start = 0
  return pool.flatMap((line) => {
    const end = Math.min(start + line.quantity, groups * size)
    const discountedUnits = end > start ? freeBefore(end) - freeBefore(start) : 0
    start += line.quantity
    return discountedUnits > 0 ? [{ index: line.index, discountedUnits, discountCents: discountedUnits * line.unitCents }] : []
  })
}

const sumCents = (lines: readonly BuyXGetYLineDiscount[]): number => lines.reduce((sum, line) => sum + line.discountCents, 0)

/**
 * Units are sorted by price, most expensive first, and cut into groups of X+Y; the Y
 * cheapest units of every complete group are free. An incomplete group gives nothing.
 * Prices 10/9/8/7/6/5 with 2+1 make 8 and 5 free. Equal prices are ordered by product, so
 * the order in which the cart was filled never matters.
 */
export function calculateBuyXGetY(settings: BuyXGetYSettings, lines: readonly BuyXGetYLine[]): BuyXGetYResult {
  const priced = lines.flatMap(({ index, key, quantity, price }): PricedLine[] => {
    const unitCents = toCents(price)
    return Number.isSafeInteger(quantity) && quantity > 0 && unitCents > 0 ? [{ index, key, quantity, unitCents }] : []
  }).sort((a, b) => b.unitCents - a.unitCents || (a.key < b.key ? -1 : a.key > b.key ? 1 : a.index - b.index))

  const pooled = new Map<string, PricedLine[]>()
  for (const line of priced) {
    const poolKey = settings.giftMechanic === 'same_product' ? line.key : ''
    const pool = pooled.get(poolKey)
    if (pool) pool.push(line)
    else pooled.set(poolKey, [line])
  }
  const size = settings.buyQuantity + settings.getQuantity
  const pools: Pool[] = [...pooled.values()].map((pool) => ({
    lines: pool, groups: Math.floor(pool.reduce((sum, line) => sum + line.quantity, 0) / size),
  }))

  const limit = settings.maxApplications ?? Number.POSITIVE_INFINITY
  if (pools.reduce((sum, pool) => sum + pool.groups, 0) > limit) {
    // Groups of one pool never get more valuable, so taking the best next group is optimal.
    const nextValue = (pool: Pool, taken: number): number => taken >= pool.groups ? 0
      : sumCents(freeUnits(pool.lines, taken + 1, settings)) - sumCents(freeUnits(pool.lines, taken, settings))
    const taken = pools.map(() => 0)
    const values = pools.map((pool) => nextValue(pool, 0))
    for (let used = 0; used < limit; used += 1) {
      const best = values.reduce((top, value, i) => (value > values[top] ? i : top), 0)
      taken[best] += 1
      values[best] = nextValue(pools[best], taken[best])
    }
    pools.forEach((pool, i) => { pool.groups = taken[i] })
  }

  const discounted = pools.flatMap((pool) => freeUnits(pool.lines, pool.groups, settings)).sort((a, b) => a.index - b.index)
  const usedIndexes = pools.flatMap((pool) => {
    let start = 0
    return pool.lines.flatMap((line) => {
      const used = start < pool.groups * size
      start += line.quantity
      return used ? [line.index] : []
    })
  }).sort((a, b) => a - b)
  return {
    discountCents: sumCents(discounted),
    eligibleCents: priced.reduce((sum, line) => sum + line.unitCents * line.quantity, 0),
    applications: pools.reduce((sum, pool) => sum + pool.groups, 0),
    lines: discounted,
    usedIndexes,
  }
}

/**
 * Applies several campaigns to one cart, the most valuable first. A line with units inside
 * a group of one campaign is closed for the others, so no unit is ever counted twice, while
 * campaigns on different products add up. Ties keep the given campaign order.
 */
export function calculateBuyXGetYCampaigns(
  campaigns: ReadonlyArray<{ id: string; settings: BuyXGetYSettings; lines: readonly BuyXGetYLine[] }>,
): { discountCents: number; eligibleCents: number; lines: Array<BuyXGetYLineDiscount & { campaignId: string }>; campaignIds: string[]; usedBy: Array<{ index: number; campaignId: string }> } {
  const result: ReturnType<typeof calculateBuyXGetYCampaigns> = { discountCents: 0, eligibleCents: 0, lines: [], campaignIds: [], usedBy: [] }
  const used = new Set<number>()
  let waiting = [...campaigns]
  while (waiting.length > 0) {
    const evaluated = waiting.map((campaign) => ({
      campaign, own: calculateBuyXGetY(campaign.settings, campaign.lines.filter((line) => !used.has(line.index))),
    }))
    const best = evaluated.reduce((top, entry) => (entry.own.discountCents > top.own.discountCents ? entry : top))
    if (best.own.discountCents <= 0) break
    best.own.usedIndexes.forEach((index) => {
      used.add(index)
      result.usedBy.push({ index, campaignId: best.campaign.id })
    })
    result.discountCents += best.own.discountCents
    result.eligibleCents += best.own.eligibleCents
    result.lines.push(...best.own.lines.map((line) => ({ ...line, campaignId: best.campaign.id })))
    result.campaignIds.push(best.campaign.id)
    waiting = waiting.filter((campaign) => campaign !== best.campaign)
  }
  result.lines.sort((a, b) => a.index - b.index)
  return result
}

/** How many units complete the next group; index is set when only that product counts. */
export function buyXGetYHints(settings: BuyXGetYSettings, lines: readonly BuyXGetYLine[]): Array<{ index?: number; missingUnits: number }> {
  if (settings.maxApplications != null && calculateBuyXGetY(settings, lines).applications >= settings.maxApplications) return []
  const size = settings.buyQuantity + settings.getQuantity
  const pools = new Map<string, { index: number; units: number }>()
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || toCents(line.price) <= 0) continue
    const key = settings.giftMechanic === 'same_product' ? line.key : ''
    const pool = pools.get(key)
    if (pool) pool.units += line.quantity
    else pools.set(key, { index: line.index, units: line.quantity })
  }
  return [...pools.values()].flatMap(({ index, units }) => units % size === 0 ? []
    : [{ ...(settings.giftMechanic === 'same_product' ? { index } : {}), missingUnits: size - (units % size) }])
}

/**
 * Conditions of an applied campaign, stored with every order line that took part, paid or free.
 * An edited order and a return are calculated from this copy, not from the current campaign.
 * A type literal so that it stays assignable to Prisma Json.
 */
export type BuyXGetYRule = {
  campaignId: string
  name?: string
  giftMechanic: GiftMechanic
  buyQuantity: number
  getQuantity: number
  maxApplications: number | null
  minOrderAmount: number
}

export type BuyXGetYRuleLine = BuyXGetYLine & { rules?: readonly BuyXGetYRule[] }

/** Free units of an order whose lines carry their rules; `lines` must be all lines of the order. */
export function recalculateGiftRules(lines: readonly BuyXGetYRuleLine[]): ReturnType<typeof calculateBuyXGetYCampaigns> {
  const subtotalCents = lines.reduce((sum, line) => sum + toCents(line.price) * line.quantity, 0)
  const campaigns = new Map<string, { id: string; settings: BuyXGetYRule; lines: BuyXGetYLine[] }>()
  for (const { rules, ...line } of lines) {
    for (const rule of rules ?? []) {
      if (subtotalCents < toCents(rule.minOrderAmount)) continue
      const campaign = campaigns.get(rule.campaignId)
      if (campaign) campaign.lines.push(line)
      else campaigns.set(rule.campaignId, { id: rule.campaignId, settings: rule, lines: [line] })
    }
  }
  return calculateBuyXGetYCampaigns([...campaigns.values()])
}

export type BuyXGetYTargets = {
  /** Explicit product list; when set, it replaces the brand/line/category conditions. */
  productIds: string[]
  excludedProductIds: string[]
  excludeSaleItems: boolean
  targetBrands: string[]
  targetBrandLineIds: string[]
  targetCategories: string[]
  targetSubcategories: string[]
}

export type BuyXGetYValidationError =
  | 'invalid_gift_mechanic'
  | 'invalid_buy_quantity'
  | 'invalid_get_quantity'
  | 'invalid_max_applications'
  | 'targets_required'

const wholeNumber = (value: unknown, max: number): number | null => {
  const number = Number(value)
  return Number.isInteger(number) && number >= 1 && number <= max ? number : null
}

/** Normalizes admin input. A campaign without any target is rejected: it would cover the whole shop. */
export function normalizeBuyXGetYSettings(input: Record<string, unknown>):
  | { ok: true; value: BuyXGetYSettings & { maxApplications: number | null } & BuyXGetYTargets }
  | { ok: false; error: BuyXGetYValidationError } {
  const giftMechanic = GIFT_MECHANICS.find((mechanic) => mechanic === input.giftMechanic)
  if (!giftMechanic) return { ok: false, error: 'invalid_gift_mechanic' }
  const buyQuantity = wholeNumber(input.buyQuantity, MAX_GROUP_PART)
  if (buyQuantity === null) return { ok: false, error: 'invalid_buy_quantity' }
  const getQuantity = wholeNumber(input.getQuantity, MAX_GROUP_PART)
  if (getQuantity === null) return { ok: false, error: 'invalid_get_quantity' }
  const unlimited = input.maxApplications === null || input.maxApplications === undefined || input.maxApplications === ''
  const maxApplications = unlimited ? null : wholeNumber(input.maxApplications, MAX_APPLICATIONS)
  if (!unlimited && maxApplications === null) return { ok: false, error: 'invalid_max_applications' }

  const productIds = uniqueStrings(input.productIds)
  const target = (value: unknown): string[] => (productIds.length > 0 ? [] : uniqueStrings(value))
  const targets = {
    targetBrands: target(input.targetBrands),
    targetBrandLineIds: target(input.targetBrandLineIds),
    targetCategories: target(input.targetCategories),
    targetSubcategories: target(input.targetSubcategories),
  }
  if (productIds.length === 0 && Object.values(targets).every((list) => list.length === 0)) return { ok: false, error: 'targets_required' }
  return {
    ok: true,
    value: {
      giftMechanic, buyQuantity, getQuantity, maxApplications,
      productIds, excludedProductIds: uniqueStrings(input.excludedProductIds), excludeSaleItems: input.excludeSaleItems === true,
      ...targets,
    },
  }
}
