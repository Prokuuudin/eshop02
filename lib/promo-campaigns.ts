import 'server-only'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import type { ResolvedLineItem } from '@/lib/server-pricing'
import { calculateDiscount } from '@/lib/promo-codes'
import type { Product } from '@/data/products'
import { loadEffectiveBrandLines, selectionMatches, type BrandLineMembershipDb, type EffectiveBrandLines } from '@/lib/brand-lines/brand-line-membership'
import {
  calculateSecondItemCampaigns,
  findOverlappingSecondItemCampaign,
  isSecondItemCampaignActive,
  normalizeSecondItemSettings,
  isSecondItemProductEligible,
  normalizeBrand as normalizeSecondItemBrand,
  SECOND_ITEM_DISCOUNT_TYPE,
  type SecondItemSettings,
} from '@/lib/second-item-discount'
import {
  BUY_X_GET_Y_TYPE,
  buyXGetYGroupKey,
  buyXGetYHints,
  calculateBuyXGetYCampaigns,
  normalizeBuyXGetYSettings,
  type BuyXGetYRule,
  type GiftMechanic,
} from '@/lib/buy-x-get-y'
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

/** Deterministic order in which second-item campaigns claim cart lines. */
export function sortSecondItemCampaigns<T extends PromoCampaign>(campaigns: T[]): T[] {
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
  campaignId?: string
  campaignName?: string
  discount: number
  eligibleAmount: number
  /** Lines the winning percent campaign covers; second-item and gift campaigns report lineDiscounts. */
  eligibleIndexes?: number[]
  freeShipping: boolean
  /** Per-line split; only second-item and buy_x_get_y campaigns produce one. */
  lineDiscounts?: CampaignLineDiscount[]
  /** Set only when buy_x_get_y campaigns won: the rules of every line that takes part, paid or free. */
  giftRules?: GiftLineRules[]
  /** Units missing for the next free item; absent while another kind of discount is better. */
  giftHints?: GiftHint[]
}

export type GiftLineRules = { index: number; rules: BuyXGetYRule[] }

export type GiftHint = Pick<BuyXGetYRule, 'campaignId' | 'name' | 'giftMechanic' | 'buyQuantity' | 'getQuantity'> & {
  missingUnits: number
  /** Only units of this line's product and variant count. */
  index?: number
}

export async function evaluatePromoCampaigns(
  items: ResolvedLineItem[],
  db: CampaignDb,
  now = new Date(),
): Promise<CampaignResult> {
  const campaigns = await readPromoCampaigns(db)
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  let best: CampaignResult = { discount: 0, eligibleAmount: 0, freeShipping: false }
  const brandLines = await loadCampaignBrandLines(db, campaigns, items.map((item) => item.id), now)

  for (const campaign of campaigns) {
    if (!campaign || !isCampaignActive(campaign, now)) continue
    if (subtotal < Math.max(0, Number(campaign.minOrderAmount) || 0)) continue
    if (campaign.type !== 'discount' && campaign.type !== 'free_shipping') continue

    const eligibleIndexes = items.flatMap((item, index) =>
      item.fromCatalog && campaignMatchesProduct(campaign, item, brandLines?.get(item.id)) ? [index] : [])
    const eligibleItems = eligibleIndexes.map((index) => items[index])
    const eligibleAmount = Math.round(eligibleItems.reduce((sum, item) => sum + item.price * item.quantity, 0) * 100) / 100
    if (eligibleAmount <= 0) continue

    const discount = campaign.type === 'discount'
      ? calculateDiscount(eligibleAmount, Math.min(100, Math.max(0, Number(campaign.discountPercent) || 0)))
      : 0
    if (campaign.type === 'discount' && discount > best.discount) {
      best = { ...best, campaignId: campaign.id, campaignName: campaign.name, discount, eligibleAmount, eligibleIndexes }
    }
    if (campaign.type === 'free_shipping' && !best.freeShipping) {
      best = {
        ...best,
        campaignId: best.campaignId ?? campaign.id,
        campaignName: best.campaignName ?? campaign.name,
        eligibleAmount: Math.max(best.eligibleAmount, eligibleAmount),
        freeShipping: true,
      }
    }
  }

  // Second-item campaigns of different brands add up; together they compete with the best
  // percentage campaign (and, in server-pricing, with the promo code) as one discount.
  const secondItemCampaigns = sortSecondItemCampaigns(campaigns
    .filter((campaign) => isSecondItemCampaign(campaign) && isCampaignActive(campaign, now)
      && subtotal >= Math.max(0, Number(campaign.minOrderAmount) || 0)))
  if (secondItemCampaigns.length > 0) {
    const secondItem = calculateSecondItemCampaigns(secondItemCampaigns, items)
    if (secondItem.discountCents / 100 > best.discount) {
      const applied = secondItemCampaigns.filter((campaign) => secondItem.campaignIds.includes(campaign.id))
      best = {
        ...best,
        campaignId: applied[0].id,
        campaignName: applied.map((campaign) => campaign.name).filter(Boolean).join(', ') || undefined,
        discount: secondItem.discountCents / 100,
        eligibleAmount: secondItem.eligibleCents / 100,
        eligibleIndexes: undefined,
        lineDiscounts: secondItem.lines.map((line) => ({
          index: line.index,
          campaignId: line.campaignId,
          discountedUnits: line.discountedUnits,
          discount: line.discountCents / 100,
        })),
      }
    }
  }

  const gifts = evaluateGiftLines(items, campaigns, brandLines, now)
  if (gifts && gifts.discount > best.discount) {
    best = { ...best, eligibleIndexes: undefined, ...gifts }
  } else if (gifts?.giftHints && best.discount === 0) {
    best = { ...best, giftHints: gifts.giftHints }
  }

  return best
}

/**
 * buy_x_get_y campaigns: they add up across products and compete with the other campaigns as
 * one discount. Returns null when no such campaign is running.
 */
function evaluateGiftLines(
  items: ResolvedLineItem[],
  campaigns: PromoCampaign[],
  brandLines: EffectiveBrandLines | undefined,
  now: Date,
): Omit<CampaignResult, 'freeShipping'> | null {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  const giftCampaigns = sortSecondItemCampaigns(campaigns
    .filter((campaign) => campaign?.type === BUY_X_GET_Y_TYPE && isCampaignActive(campaign, now)
      && subtotal >= Math.max(0, Number(campaign.minOrderAmount) || 0)))
    .flatMap((campaign) => {
      const settings = normalizeBuyXGetYSettings(campaign)
      if (!settings.ok) return []
      const lines = items.flatMap((item, index) => isBuyXGetYItemEligible(campaign, item, brandLines?.get(item.id))
        ? [{ index, key: buyXGetYGroupKey(item.id, item.variantKey), quantity: item.quantity, price: item.price }] : [])
      const { giftMechanic, buyQuantity, getQuantity, maxApplications } = settings.value
      const rule: BuyXGetYRule = {
        campaignId: campaign.id, ...(campaign.name ? { name: campaign.name } : {}),
        giftMechanic, buyQuantity, getQuantity, maxApplications, minOrderAmount: Math.max(0, Number(campaign.minOrderAmount) || 0),
      }
      return [{ id: campaign.id, settings: settings.value, lines, rule }]
    })
  if (giftCampaigns.length === 0) return null

  const gifts = calculateBuyXGetYCampaigns(giftCampaigns)
  const applied = giftCampaigns.filter((campaign) => gifts.campaignIds.includes(campaign.id))
  const giftRules = items.flatMap((_, index) => {
    const rules = applied.filter((campaign) => campaign.lines.some((line) => line.index === index)).map((campaign) => campaign.rule)
    return rules.length > 0 ? [{ index, rules }] : []
  })
  const giftHints = giftCampaigns.flatMap(({ id, settings, lines, rule }) => {
    const free = lines.filter((line) => !gifts.usedBy.some((used) => used.index === line.index && used.campaignId !== id))
    const { name, giftMechanic, buyQuantity, getQuantity } = rule
    return buyXGetYHints(settings, free).map((hint) => ({ campaignId: id, ...(name ? { name } : {}), giftMechanic, buyQuantity, getQuantity, ...hint }))
  })
  return {
    ...(applied.length > 0 ? {
      campaignId: gifts.campaignIds[0],
      campaignName: applied.map((campaign) => campaign.rule.name).filter(Boolean).join(', ') || undefined,
      lineDiscounts: gifts.lines.map(({ index, campaignId, discountedUnits, discountCents }) => ({ index, campaignId, discountedUnits, discount: discountCents / 100 })),
      giftRules,
    } : {}),
    discount: gifts.discountCents / 100,
    eligibleAmount: gifts.eligibleCents / 100,
    ...(giftHints.length > 0 ? { giftHints } : {}),
  }
}

/**
 * Gift campaigns only, at the given prices: staff orders keep their typed prices and manual
 * discount, but the customer gets the same free units as in the shop.
 */
export async function evaluateGiftCampaigns(items: ResolvedLineItem[], db: CampaignDb, now = new Date()): Promise<CampaignResult> {
  const empty: CampaignResult = { discount: 0, eligibleAmount: 0, freeShipping: false }
  if (!isBuyXGetYEnabled()) return empty
  const campaigns = await readPromoCampaigns(db)
  const gifts = evaluateGiftLines(items, campaigns, await loadCampaignBrandLines(db, campaigns, items.map((item) => item.id), now), now)
  return { ...empty, ...gifts }
}

/**
 * Products that take part in the stored campaigns now. Used when staff add a new product to an
 * order whose gift is recalculated; a campaign deleted meanwhile takes no new products.
 */
export async function findGiftCampaignProducts(
  items: ResolvedLineItem[],
  campaignIds: readonly string[],
  db: CampaignDb,
): Promise<Map<string, Set<string>>> {
  const campaigns = (await readPromoCampaigns(db)).filter((campaign) => campaign?.type === BUY_X_GET_Y_TYPE && campaignIds.includes(campaign.id))
  const brandLines = campaigns.some((campaign) => campaignBrandLineIds(campaign).length > 0)
    ? await loadEffectiveBrandLines(db, items.map((item) => item.id)) : undefined
  return new Map(campaigns.map((campaign) => [campaign.id, new Set(items
    .filter((item) => isBuyXGetYItemEligible(campaign, item, brandLines?.get(item.id))).map((item) => item.id))]))
}
