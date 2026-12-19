/**
 * "Second item of the same brand" campaign: in every pair of eligible units the cheaper
 * unit is discounted. Pure and dependency-free: eligibility, dates and admin validation.
 * The pairs themselves are calculated together with all other campaigns in
 * lib/promotion-allocation.ts.
 *
 * All money math is integer cents. Euro inputs (already 2-decimal catalog prices) are
 * converted once with toCents; the result is converted back only by callers.
 */

export const SECOND_ITEM_DISCOUNT_TYPE = 'second_item_discount'
export const CAMPAIGN_TIME_ZONE = 'Europe/Riga'

export type SecondItemSettings = {
  targetBrands: string[]
  discountPercent: number
  /** Empty: every product of the brand participates. */
  productIds?: string[]
  excludedProductIds?: string[]
  excludeSaleItems?: boolean
  /** null/undefined: no limit on the number of pairs per order. */
  maxPairs?: number | null
}

export type SecondItemCampaignConfig = SecondItemSettings & {
  id: string
  name?: string
  startDate: string
  endDate: string
  active: boolean
}

export function toCents(euros: number): number {
  return Number.isFinite(euros) ? Math.round(euros * 100) : 0
}

export function normalizeBrand(value: string | undefined | null): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Calendar day (YYYY-MM-DD) in Europe/Riga, independent of the server time zone. */
export function rigaDay(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CAMPAIGN_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/** Runs from 00:00 of startDate to the end of endDate, both Riga calendar days. */
export function isSecondItemCampaignActive(campaign: Pick<SecondItemCampaignConfig, 'active' | 'startDate' | 'endDate'>, now = new Date()): boolean {
  const start = String(campaign.startDate ?? '').slice(0, 10)
  const end = String(campaign.endDate ?? '').slice(0, 10)
  if (!campaign.active || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return false
  const today = rigaDay(now)
  return start <= today && (!end || today <= end)
}

function validPercent(value: unknown): number | null {
  const percent = Number(value)
  return Number.isInteger(percent) && percent >= 1 && percent <= 100 ? percent : null
}

function validMaxPairs(value: unknown): number | null {
  const pairs = Number(value)
  return Number.isInteger(pairs) && pairs >= 1 ? pairs : null
}

/** Product-level eligibility (brand, product lists, sale exclusion, positive price). */
export function isSecondItemProductEligible(
  settings: SecondItemSettings,
  product: { id: string; price: number; oldPrice?: number | null; brand?: string },
): boolean {
  const brand = normalizeBrand(settings.targetBrands?.[0])
  if (!brand || normalizeBrand(product.brand) !== brand) return false
  if (toCents(product.price) <= 0) return false
  const productIds = Array.isArray(settings.productIds) ? settings.productIds : []
  if (productIds.length > 0 && !productIds.includes(product.id)) return false
  if (Array.isArray(settings.excludedProductIds) && settings.excludedProductIds.includes(product.id)) return false
  if (settings.excludeSaleItems && product.oldPrice != null && product.oldPrice > product.price) return false
  return true
}

/** Percent and pair limit of a stored campaign; null when its percent is unusable. */
export function secondItemTerms(settings: SecondItemSettings): { percent: number; maxPairs: number | null } | null {
  const percent = validPercent(settings.discountPercent)
  return percent === null ? null : { percent, maxPairs: validMaxPairs(settings.maxPairs) }
}

export function uniqueStrings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean))] : []
}

export type SecondItemValidationError =
  | 'brand_required'
  | 'invalid_discount_percent'
  | 'invalid_max_pairs'

/** Normalizes admin input for a second-item campaign. */
export function normalizeSecondItemSettings(input: Record<string, unknown>):
  | { ok: true; value: Required<Omit<SecondItemSettings, 'maxPairs'>> & { maxPairs: number | null } }
  | { ok: false; error: SecondItemValidationError } {
  const brands = uniqueStrings(input.targetBrands)
  if (brands.length !== 1) return { ok: false, error: 'brand_required' }
  const discountPercent = validPercent(input.discountPercent)
  if (discountPercent === null) return { ok: false, error: 'invalid_discount_percent' }
  const rawMaxPairs = input.maxPairs
  const unlimited = rawMaxPairs === null || rawMaxPairs === undefined || rawMaxPairs === '' || rawMaxPairs === 0
  const maxPairs = unlimited ? null : validMaxPairs(rawMaxPairs)
  if (!unlimited && maxPairs === null) return { ok: false, error: 'invalid_max_pairs' }
  return {
    ok: true,
    value: {
      targetBrands: brands,
      discountPercent,
      productIds: uniqueStrings(input.productIds),
      excludedProductIds: uniqueStrings(input.excludedProductIds),
      excludeSaleItems: input.excludeSaleItems === true,
      maxPairs,
    },
  }
}

function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  const aTo = aEnd || '9999-12-31'
  const bTo = bEnd || '9999-12-31'
  return aStart <= bTo && bStart <= aTo
}

/**
 * Another second-item campaign for the same brand whose dates intersect. Inactive
 * campaigns count too: they can be switched on later without passing validation again.
 */
export function findOverlappingSecondItemCampaign<T extends { id: string; type: string; startDate: string; endDate: string; targetBrands?: string[] }>(
  campaigns: readonly T[],
  candidate: { id?: string; startDate: string; endDate: string; targetBrands: string[] },
): T | undefined {
  const brand = normalizeBrand(candidate.targetBrands[0])
  return campaigns.find((campaign) => campaign.id !== candidate.id
    && campaign.type === SECOND_ITEM_DISCOUNT_TYPE
    && normalizeBrand(campaign.targetBrands?.[0]) === brand
    && rangesOverlap(
      String(campaign.startDate ?? '').slice(0, 10), String(campaign.endDate ?? '').slice(0, 10),
      candidate.startDate.slice(0, 10), candidate.endDate.slice(0, 10),
    ))
}
