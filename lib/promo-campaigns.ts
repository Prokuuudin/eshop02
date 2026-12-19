import 'server-only'
import { isBoundedCart, MAX_APPLICABLE_CAMPAIGNS, MAX_RUNNING_CAMPAIGNS, PricingComplexityError } from '@/lib/cart-limits'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import type { ResolvedLineItem } from '@/lib/server-pricing'
import type { Product } from '@/data/products'
import { loadEffectiveBrandLines, selectionMatches, type BrandLineMembershipDb, type EffectiveBrandLines } from '@/lib/brand-lines/brand-line-membership'
import {
  findOverlappingSecondItemCampaign,
  isSecondItemCampaignActive,
  normalizeSecondItemSettings,
  isSecondItemProductEligible,
  normalizeBrand as normalizeSecondItemBrand,
  SECOND_ITEM_DISCOUNT_TYPE,
  secondItemTerms,
  toCents,
  type SecondItemSettings,
} from '@/lib/second-item-discount'
import {
  BUY_X_GET_Y_TYPE,
  buyXGetYGroupKey,
  buyXGetYHints,
  normalizeBuyXGetYSettings,
  type BuyXGetYRule,
  type GiftMechanic,
} from '@/lib/buy-x-get-y'
import { allocatePromotions, type PromotionRule, type PromotionTerm } from '@/lib/promotion-allocation'
import { asSpecs, isVariantParent } from '@/lib/product-variants'

export const PROMO_CAMPAIGNS_KEY = 'promo-campaigns'

export type PromoCampaign = {
  id: string
  name: string
  description: string
  type: 'discount' | 'gift' | 'bundle' | 'free_shipping' | typeof SECOND_ITEM_DISCOUNT_TYPE | typeof BUY_X_GET_Y_TYPE
  discountPercent: number
  showOldPrice?: boolean
  startDate: string
  endDate: string
  active: boolean
  targetCategories: string[]
  targetSubcategories: string[]
  targetBrands: string[]
  /** Product lines (BrandLine ids); a selected line covers its whole subtree. */
  targetBrandLineIds?: string[]
  minOrderAmount: number
  /** second_item_discount (see lib/second-item-discount.ts) and buy_x_get_y. */
  productIds?: string[]
  excludedProductIds?: string[]
  excludeSaleItems?: boolean
  /** second_item_discount only. */
  maxPairs?: number | null
  /** buy_x_get_y only (see lib/buy-x-get-y.ts). */
  giftMechanic?: GiftMechanic
  buyQuantity?: number
  getQuantity?: number
  maxApplications?: number | null
  createdAt: string
  updatedAt: string
}

type CampaignDb = Pick<ExtendedTransactionClient, 'keyValueSetting'> & BrandLineMembershipDb

/** Calendar day (YYYY-MM-DD) in the server's local time, the time zone campaign dates are read in. */
function localDay(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * A campaign whose start date is still ahead is scheduled and always armed: it goes live
 * by its dates without anyone switching it on. Pausing applies once it has started.
 */
export function campaignActiveFlag(startDate: string, requested: unknown, now = new Date()): boolean {
  return startDate.slice(0, 10) > localDay(now) || requested !== false
}

/**
 * Release switch of buy_x_get_y: until the cart, orders, invoices and returns support free
 * units, such a campaign can only be saved as an inactive draft and is never applied.
 * Read per request; anything but "true" keeps it off.
 */
export function isBuyXGetYEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.BUY_X_GET_Y_ENABLED?.trim() === 'true'
}

export function isCampaignActive(campaign: PromoCampaign, now = new Date()): boolean {
  if (campaign.type === BUY_X_GET_Y_TYPE) return isBuyXGetYEnabled() && isSecondItemCampaignActive(campaign, now)
  // Second-item campaigns are dated in Europe/Riga regardless of the server time zone.
  if (campaign.type === SECOND_ITEM_DISCOUNT_TYPE) return isSecondItemCampaignActive(campaign, now)
  // Both ends are local calendar days: the campaign runs from 00:00 of startDate to the end of endDate.
  const start = new Date(`${String(campaign.startDate ?? '').slice(0, 10)}T00:00:00`)
  const end = campaign.endDate ? new Date(`${campaign.endDate.slice(0, 10)}T23:59:59.999`) : null
  return !!campaign.active && Number.isFinite(start.getTime()) && now >= start
    && (!end || (Number.isFinite(end.getTime()) && now <= end))
}

/** Stop before preparing the calculation when the active set itself exceeds the envelope. */
function boundedRunningCampaigns(campaigns: readonly PromoCampaign[], now: Date): PromoCampaign[] {
  const active: PromoCampaign[] = []
  for (const campaign of campaigns) {
    if (!campaign || !isCampaignActive(campaign, now)) continue
    active.push(campaign)
    if (active.length > MAX_RUNNING_CAMPAIGNS) throw new PricingComplexityError()
  }
  return active
}

export function campaignBrandLineIds(campaign: PromoCampaign): string[] {
  return Array.isArray(campaign.targetBrandLineIds) ? campaign.targetBrandLineIds : []
}

export function campaignMatchesProduct(
  campaign: PromoCampaign,
  product: { brand?: string; category?: string; subcategory?: string },
  effectiveBrandLines?: ReadonlySet<string>,
): boolean {
  const brandLineIds = campaignBrandLineIds(campaign)
  if (brandLineIds.length > 0 && !selectionMatches(brandLineIds, effectiveBrandLines)) return false
  const categories = Array.isArray(campaign.targetCategories) ? campaign.targetCategories : []
  const subcategories = Array.isArray(campaign.targetSubcategories) ? campaign.targetSubcategories : []
  const brands = Array.isArray(campaign.targetBrands) ? campaign.targetBrands : []
  const normalizeBrand = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
  return (!categories.length || categories.includes(product.category ?? ''))
    && (!subcategories.length || subcategories.includes(product.subcategory ?? ''))
    && (!brands.length || brands.some((brand) => normalizeBrand(brand) === normalizeBrand(product.brand ?? '')))
}

export type SavableCampaignType = 'discount' | 'free_shipping' | typeof SECOND_ITEM_DISCOUNT_TYPE | typeof BUY_X_GET_Y_TYPE

/** Campaign types the admin API can create or edit (gift/bundle are not implemented). */
export function parseCampaignType(value: unknown): SavableCampaignType | null {
  return value === 'discount' || value === 'free_shipping' || value === SECOND_ITEM_DISCOUNT_TYPE || value === BUY_X_GET_Y_TYPE ? value : null
}

/** Fields a saved campaign keeps only while it is a second-item campaign. */
export const SECOND_ITEM_ONLY_FIELDS = { productIds: undefined, excludedProductIds: undefined, excludeSaleItems: undefined, maxPairs: undefined }

/** Fields a saved campaign keeps only while it is a buy_x_get_y campaign. */
export const BUY_X_GET_Y_ONLY_FIELDS = { giftMechanic: undefined, buyQuantity: undefined, getQuantity: undefined, maxApplications: undefined }

type CampaignFailure = { ok: false; status: number; body: Record<string, unknown> }

/**
 * Validates admin input for a buy_x_get_y campaign. Product lists are looked up only when
 * they were submitted, so a stored campaign can still be paused after a product is deleted.
 */
export async function validateBuyXGetYCampaignInput(
  db: Pick<ExtendedTransactionClient, 'product'>,
  input: Record<string, unknown>,
  listsSubmitted = true,
): Promise<{ ok: true; fields: Partial<PromoCampaign> } | CampaignFailure> {
  const settings = normalizeBuyXGetYSettings(input)
  if (!settings.ok) return { ok: false, status: 400, body: { error: settings.error } }
  const ids = [...new Set([...settings.value.productIds, ...settings.value.excludedProductIds])]
  if (listsSubmitted && ids.length > 0) {
    const rows = await db.product.findMany({ where: { id: { in: ids }, isDeleted: false }, select: { id: true, technicalSpecs: true } })
    const unknown = ids.filter((id) => !rows.some((row) => row.id === id))
    if (unknown.length > 0) return { ok: false, status: 422, body: { error: 'unknown_products', ids: unknown } }
    // The cart only ever holds the shades, so a listed parent card would silently match nothing.
    const parents = rows.filter((row) => isVariantParent({ technicalSpecs: asSpecs(row.technicalSpecs) })).map((row) => row.id)
    if (parents.length > 0) return { ok: false, status: 422, body: { error: 'variant_parent_products', ids: parents } }
  }
  return { ok: true, fields: { ...settings.value, maxPairs: undefined, discountPercent: 0, showOldPrice: false } }
}

type GiftEligibilityItem = Pick<ResolvedLineItem, 'id' | 'price' | 'oldPrice' | 'brand' | 'category' | 'subcategory' | 'fromCatalog'>

/** Whether a cart line takes part; a stored campaign without any target matches nothing. */
function isBuyXGetYItemEligible(campaign: PromoCampaign, item: GiftEligibilityItem, effectiveBrandLines?: ReadonlySet<string>): boolean {
  if (!item.fromCatalog || campaign.excludedProductIds?.includes(item.id)) return false
  if (campaign.excludeSaleItems && item.oldPrice != null && item.oldPrice > item.price) return false
  if (campaign.productIds?.length) return campaign.productIds.includes(item.id)
  const hasTargets = [campaign.targetBrands, campaign.targetBrandLineIds, campaign.targetCategories, campaign.targetSubcategories].some((list) => !!list?.length)
  return hasTargets && campaignMatchesProduct(campaign, item, effectiveBrandLines)
}

/**
 * Validates admin input for a second-item campaign against the other saved campaigns.
 * The returned fields replace every targeting field: only one brand and product lists apply.
 */
export function validateSecondItemCampaignInput(
  input: Record<string, unknown>,
  campaigns: readonly PromoCampaign[],
  candidate: { id?: string; startDate: string; endDate: string },
):
  | { ok: true; fields: Pick<PromoCampaign, 'targetBrands' | 'discountPercent' | 'productIds' | 'excludedProductIds' | 'excludeSaleItems' | 'maxPairs' | 'targetCategories' | 'targetSubcategories' | 'targetBrandLineIds' | 'showOldPrice'> }
  | { ok: false; status: number; body: Record<string, unknown> } {
  const settings = normalizeSecondItemSettings(input)
  if (!settings.ok) return { ok: false, status: 400, body: { error: settings.error } }
  const overlap = findOverlappingSecondItemCampaign(campaigns, { ...candidate, targetBrands: settings.value.targetBrands })
  if (overlap) return { ok: false, status: 409, body: { error: 'overlapping_second_item_campaign', id: overlap.id, name: overlap.name } }
  return {
    ok: true,
    fields: { ...settings.value, targetCategories: [], targetSubcategories: [], targetBrandLineIds: [], showOldPrice: false },
  }
}

/**
 * Selected or excluded products that are not of the campaign's brand. Such a product can
 * never be discounted, so saving it would only mislead the admin.
 */
export async function secondItemProductsOutsideBrand(
  db: Pick<ExtendedTransactionClient, 'product'>,
  fields: { targetBrands: string[]; productIds?: string[]; excludedProductIds?: string[] },
): Promise<string[]> {
  const ids = [...new Set([...(fields.productIds ?? []), ...(fields.excludedProductIds ?? [])])]
  if (ids.length === 0) return []
  const brand = normalizeSecondItemBrand(fields.targetBrands[0])
  const rows = await db.product.findMany({ where: { id: { in: ids } }, select: { id: true, brand: true } })
  const brandById = new Map(rows.map((row) => [row.id, normalizeSecondItemBrand(row.brand)]))
  return ids.filter((id) => brandById.get(id) !== brand)
}

export async function readPromoCampaigns(db: CampaignDb): Promise<PromoCampaign[]> {
  const row = await db.keyValueSetting.findUnique({ where: { key: PROMO_CAMPAIGNS_KEY } })
  return Array.isArray(row?.value) ? row.value as unknown as PromoCampaign[] : []
}

/**
 * Membership needed to show line-targeted campaign offers; undefined (and no query)
 * when no active campaign targets product lines.
 */
export async function loadCampaignBrandLines(
  db: BrandLineMembershipDb,
  campaigns: PromoCampaign[],
  productIds: readonly string[],
  now = new Date(),
): Promise<EffectiveBrandLines | undefined> {
  const needed = campaigns.some((campaign) => campaign && isCampaignActive(campaign, now) && campaignBrandLineIds(campaign).length > 0)
  return needed ? loadEffectiveBrandLines(db, productIds) : undefined
}

export function isSecondItemCampaign(campaign: PromoCampaign): campaign is PromoCampaign & SecondItemSettings {
  return campaign?.type === SECOND_ITEM_DISCOUNT_TYPE
}

/** Order in which applied campaigns are named. */
function sortCampaigns<T extends PromoCampaign>(campaigns: T[]): T[] {
  return [...campaigns].sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id))
}

/** Campaign offers are display metadata; catalog/cart prices stay authoritative. */
export function attachCampaignOffers(products: Product[], campaigns: PromoCampaign[], now = new Date(), brandLines?: EffectiveBrandLines): Product[] {
  const active = campaigns.filter((campaign) => isCampaignActive(campaign, now)
    && campaign.type === 'discount' && Number.isFinite(campaign.discountPercent) && campaign.discountPercent > 0)
  const secondItem = campaigns.filter((campaign) => isSecondItemCampaign(campaign) && isCampaignActive(campaign, now)
    && Number.isInteger(campaign.discountPercent) && campaign.discountPercent >= 1 && campaign.discountPercent <= 100)
  const gifts = campaigns.filter((campaign) => campaign?.type === BUY_X_GET_Y_TYPE && isCampaignActive(campaign, now))
    .flatMap((campaign) => {
      const settings = normalizeBuyXGetYSettings(campaign)
      return settings.ok ? [{ campaign, settings: settings.value }] : []
    })
  return products.map((product) => ({
    ...product,
    // Also a badge only: the free units are calculated for the cart.
    ...(gifts.length > 0 ? {
      giftOffers: gifts.filter(({ campaign }) => isBuyXGetYItemEligible(campaign, { ...product, fromCatalog: product.price > 0 }, brandLines?.get(product.id)))
        .map(({ campaign, settings }) => ({
          id: campaign.id,
          giftMechanic: settings.giftMechanic,
          buyQuantity: settings.buyQuantity,
          getQuantity: settings.getQuantity,
          minOrderAmount: Math.max(0, Number(campaign.minOrderAmount) || 0),
          ...(campaign.name ? { name: campaign.name } : {}),
        })),
    } : {}),
    // A badge only: the product price never changes, the discount is applied to the cart.
    ...(secondItem.length > 0 ? {
      secondItemOffers: secondItem.filter((campaign) => isSecondItemProductEligible(campaign, product)).map((campaign) => ({
        id: campaign.id,
        discountPercent: campaign.discountPercent,
        minOrderAmount: Math.max(0, Number(campaign.minOrderAmount) || 0),
        ...(campaign.name ? { name: campaign.name } : {}),
      })),
    } : {}),
    campaignOffers: active.filter((campaign) => campaignMatchesProduct(campaign, product, brandLines?.get(product.id))).map((campaign) => ({
      id: campaign.id,
      discountPercent: Math.min(100, campaign.discountPercent),
      minOrderAmount: Math.max(0, Number(campaign.minOrderAmount) || 0),
      ...(campaign.name ? { name: campaign.name } : {}),
      ...(campaign.showOldPrice !== undefined ? { showOldPrice: campaign.showOldPrice } : {}),
    })).sort((a, b) => b.discountPercent - a.discountPercent),
  }))
}

/** attachCampaignOffers with the product-line membership that line-targeted campaigns need. */
export async function attachCampaignOffersFromDb(db: BrandLineMembershipDb, products: Product[], campaigns: PromoCampaign[], now = new Date()): Promise<Product[]> {
  return attachCampaignOffers(products, campaigns, now, await loadCampaignBrandLines(db, campaigns, products.map((product) => product.id), now))
}

export type CampaignLineDiscount = {
  /** Index into the evaluated item list. */
  index: number
  campaignId: string
  discountedUnits: number
  /** Euros, exact cents. */
  discount: number
}

export type CampaignResult = {
  /** The applied campaign that brings most; all of them are in the name. */
  campaignId?: string
  campaignName?: string
  discount: number
  eligibleAmount: number
  /** Discount of every item, euros, when a percent campaign applies alone; every other result reports lineDiscounts. */
  discountShares?: number[]
  freeShipping: boolean
  /** Split of the discount by line and campaign; a line may have several entries. */
  lineDiscounts?: CampaignLineDiscount[]
  /** Set only when a gift applies: the gift rules of every line they cover, paid or free. */
  giftRules?: GiftLineRules[]
  /** Percentage and second-item conditions per line, when the discount cannot be recalculated without them. */
  lineTerms?: LineTerms[]
  /** Units missing for the next free item, counted without the units another campaign discounts. */
  giftHints?: GiftHint[]
}

export type GiftLineRules = { index: number; rules: BuyXGetYRule[] }
export type LineTerms = { index: number; terms: PromotionTerm[] }

export type GiftHint = Pick<BuyXGetYRule, 'campaignId' | 'name' | 'giftMechanic' | 'buyQuantity' | 'getQuantity'> & {
  missingUnits: number
  /** Only units of this line's product and variant count. */
  index?: number
}

export const isGiftRule = (rule: PromotionRule): rule is BuyXGetYRule => !('type' in rule)

/** Conditions of a stored campaign for the calculation; null when they are broken or not a discount. */
export function toPromotionRule(campaign: PromoCampaign): PromotionRule | null {
  const base = {
    campaignId: campaign.id, ...(campaign.name ? { name: campaign.name } : {}),
    minOrderAmount: Math.max(0, Number(campaign.minOrderAmount) || 0),
    ...(campaign.createdAt ? { createdAt: String(campaign.createdAt) } : {}),
  }
  if (campaign.type === BUY_X_GET_Y_TYPE) {
    const settings = normalizeBuyXGetYSettings(campaign)
    if (!settings.ok) return null
    const { giftMechanic, buyQuantity, getQuantity, maxApplications } = settings.value
    return { ...base, giftMechanic, buyQuantity, getQuantity, maxApplications }
  }
  if (campaign.type === SECOND_ITEM_DISCOUNT_TYPE) {
    const terms = secondItemTerms(campaign)
    return terms && { type: 'second_item', ...base, ...terms }
  }
  const percent = Math.min(100, Math.max(0, Number(campaign.discountPercent) || 0))
  return campaign.type === 'discount' && percent > 0 ? { type: 'percent', ...base, percent } : null
}

/** Whether a discount campaign covers a cart line. */
function isCampaignItemEligible(campaign: PromoCampaign, item: GiftEligibilityItem, effectiveBrandLines?: ReadonlySet<string>): boolean {
  if (campaign.type === BUY_X_GET_Y_TYPE) return isBuyXGetYItemEligible(campaign, item, effectiveBrandLines)
  if (!item.fromCatalog) return false
  return campaign.type === SECOND_ITEM_DISCOUNT_TYPE ? isSecondItemProductEligible(campaign, item) : campaignMatchesProduct(campaign, item, effectiveBrandLines)
}

/**
 * Discount of all running campaigns together. Campaigns on different products add up, a unit
 * never gets two discounts, and the customer gets the best combination
 * (lib/promotion-allocation.ts). A promo code competes with the result as a whole, see
 * recomputeOrderPricing.
 */
export async function evaluatePromoCampaigns(
  items: ResolvedLineItem[],
  db: CampaignDb,
  now = new Date(),
): Promise<CampaignResult> {
  if (!isBoundedCart(items)) throw new PricingComplexityError()
  const campaigns = boundedRunningCampaigns(await readPromoCampaigns(db), now)
  const brandLines = await loadCampaignBrandLines(db, campaigns, items.map((item) => item.id), now)
  const result: CampaignResult = { freeShipping: false, ...evaluateDiscounts(items, campaigns, brandLines, now) }

  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  for (const campaign of campaigns) {
    if (campaign?.type !== 'free_shipping' || !isCampaignActive(campaign, now)) continue
    if (subtotal < Math.max(0, Number(campaign.minOrderAmount) || 0)) continue
    const eligibleAmount = grossOf(items.filter((item) => isCampaignItemEligible(campaign, item, brandLines?.get(item.id))))
    if (eligibleAmount <= 0) continue
    return {
      ...result,
      campaignId: result.campaignId ?? campaign.id,
      campaignName: result.campaignName ?? campaign.name,
      eligibleAmount: Math.max(result.eligibleAmount, eligibleAmount),
      freeShipping: true,
    }
  }
  return result
}

const grossOf = (items: ResolvedLineItem[]): number => items.reduce((sum, item) => sum + toCents(item.price) * item.quantity, 0) / 100

/** All discount campaigns that run at `now`; free shipping is not a discount. */
function evaluateDiscounts(
  items: ResolvedLineItem[],
  campaigns: PromoCampaign[],
  brandLines: EffectiveBrandLines | undefined,
  now: Date,
): Omit<CampaignResult, 'freeShipping'> {
  const subtotalCents = toCents(grossOf(items))
  const running = sortCampaigns(campaigns.filter((campaign) => campaign && isCampaignActive(campaign, now))).flatMap((campaign) => {
    const rule = toPromotionRule(campaign)
    return rule && subtotalCents >= toCents(rule.minOrderAmount) ? [{ campaign, rule }] : []
  })
  if (running.length === 0) return { discount: 0, eligibleAmount: 0 }

  const lines = items.map((item, index) => ({
    index, key: buyXGetYGroupKey(item.id, item.variantKey), quantity: item.quantity, price: item.price,
    rules: running.filter(({ campaign }) => isCampaignItemEligible(campaign, item, brandLines?.get(item.id))).map(({ rule }) => rule),
  }))
  if (new Set(lines.flatMap((line) => line.rules.map((rule) => rule.campaignId))).size > MAX_APPLICABLE_CAMPAIGNS) throw new PricingComplexityError()
  const allocation = allocatePromotions(lines, subtotalCents, true)
  const applied = running.map(({ rule }) => rule).filter((rule) => allocation.campaignIds.includes(rule.campaignId))

  // Units that another campaign already discounts are not promised to a gift.
  const usedUnits = items.map(() => ({ all: 0, by: new Map<string, number>() }))
  for (const { index, campaignId, units } of allocation.used) {
    usedUnits[index].all += units
    usedUnits[index].by.set(campaignId, units)
  }
  const giftHints = running.flatMap(({ rule }) => {
    if (!isGiftRule(rule)) return []
    const free = lines.filter((line) => line.rules.includes(rule)).map((line) => ({
      ...line,
      quantity: line.quantity - usedUnits[line.index].all + (usedUnits[line.index].by.get(rule.campaignId) ?? 0),
    }))
    const { campaignId, name, giftMechanic, buyQuantity, getQuantity } = rule
    return buyXGetYHints(rule, free).map((hint) => ({ campaignId, ...(name ? { name } : {}), giftMechanic, buyQuantity, getQuantity, ...hint }))
  })
  const hints = giftHints.length > 0 ? { giftHints } : {}
  if (applied.length === 0) return { discount: 0, eligibleAmount: 0, ...hints }

  const common = {
    campaignId: allocation.campaignIds[0],
    campaignName: applied.map((rule) => rule.name).filter(Boolean).join(', ') || undefined,
    discount: allocation.discountCents / 100,
    eligibleAmount: grossOf(items.filter((_, index) => applied.some((rule) => lines[index].rules.includes(rule)))),
    ...hints,
  }
  const percentages = applied.filter((rule) => !isGiftRule(rule) && rule.type === 'percent').length
  if (percentages === 1 && applied.length === 1) {
    // The shares of the calculation itself: splitting the discount again would also charge lines of
    // a campaign whose own discount was rounded to nothing.
    const discountShares = items.map(() => 0)
    for (const { index, discountCents } of allocation.lines) discountShares[index] = discountCents / 100
    return { ...common, discountShares }
  }
  const gifts = applied.some(isGiftRule)
  const perLine = <T extends PromotionRule>(matches: (rule: PromotionRule) => rule is T) => lines.flatMap(({ index, rules }) => {
    const own = rules.filter(matches)
    return own.length > 0 ? [{ index, own }] : []
  })
  return {
    ...common,
    lineDiscounts: allocation.lines.map(({ index, campaignId, discountedUnits, discountCents }) => ({ index, campaignId, discountedUnits, discount: discountCents / 100 })),
    ...(gifts ? { giftRules: perLine(isGiftRule).map(({ index, own }) => ({ index, rules: own })) } : {}),
    ...(gifts || percentages > 0
      ? { lineTerms: perLine((rule): rule is PromotionTerm => !isGiftRule(rule)).map(({ index, own }) => ({ index, terms: own })) } : {}),
  }
}

/**
 * Gift campaigns only, at the given prices: staff orders keep their typed prices and manual
 * discount, but the customer gets the same free units as in the shop.
 */
export async function evaluateGiftCampaigns(items: ResolvedLineItem[], db: CampaignDb, now = new Date()): Promise<CampaignResult> {
  if (!isBuyXGetYEnabled()) return { discount: 0, eligibleAmount: 0, freeShipping: false }
  if (!isBoundedCart(items)) throw new PricingComplexityError()
  const campaigns = boundedRunningCampaigns((await readPromoCampaigns(db)).filter((campaign) => campaign?.type === BUY_X_GET_Y_TYPE), now)
  return { freeShipping: false, ...evaluateDiscounts(items, campaigns, await loadCampaignBrandLines(db, campaigns, items.map((item) => item.id), now), now) }
}

/**
 * Products that the given stored campaigns cover now. Used when staff add a new product to an
 * order whose campaigns are recalculated; a campaign deleted meanwhile takes no new products.
 */
export async function findCampaignProducts(
  items: ResolvedLineItem[],
  campaignIds: readonly string[],
  db: CampaignDb,
): Promise<Map<string, Set<string>>> {
  const campaigns = (await readPromoCampaigns(db)).filter((campaign) => campaign && campaignIds.includes(campaign.id))
  const brandLines = campaigns.some((campaign) => campaignBrandLineIds(campaign).length > 0)
    ? await loadEffectiveBrandLines(db, items.map((item) => item.id)) : undefined
  return new Map(campaigns.map((campaign) => [campaign.id, new Set(items
    .filter((item) => isCampaignItemEligible(campaign, item, brandLines?.get(item.id))).map((item) => item.id))]))
}
