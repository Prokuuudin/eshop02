import { getShippingSettings } from './shipping-settings-server'
import 'server-only'
import { prisma } from '@/lib/prisma'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import { calculatePrice } from '@/lib/customer-segmentation'
import { calculateDiscount } from '@/lib/promo-codes'
import { calculateVatForModel, giftLineDiscounts, NEW_ORDER_VAT_MODEL, type NewOrderVatModel } from '@/lib/tax'
import { calcEarnedPointsForPayment, pointsToEuros, eurosToPoints } from '@/lib/bonus-program'
import { calcDeliveryFee } from '@/lib/delivery'
import { getBonusProgramConfig } from '@/lib/bonus-config-server-store'
import { toNum } from '@/lib/decimal'
import productSubcategories from '@/data/product-subcategories.json'
import { splitDiscount } from '@/lib/discount-split'
import { evaluatePromoCampaigns, type CampaignLineDiscount, type GiftLineRules, type LineTerms } from '@/lib/promo-campaigns'
import { getValidOldPrice } from '@/lib/product-campaign-price'
import { isPurchasable, PURCHASABLE_PRODUCT_WHERE } from '@/lib/product-sellability'
import { loadEffectiveBrandLines, selectionMatches } from '@/lib/brand-lines/brand-line-membership'
import { asSpecs, getVariantParentId, isValidVariantLink, isVariantParent, parseVariantKey, resolveVariantsForSale, variantUnitPrice } from '@/lib/product-variants'

const SUBCATEGORY_BY_PRODUCT_ID = productSubcategories as Record<string, string>

// Authoritative server-side pricing. Never trust client-supplied prices/totals:
// recompute everything from the DB catalog so a tampered request cannot lower the charge.
//
// Note: money storage is Decimal/exact now, but the arithmetic in this file (and in
// lib/tax.ts, lib/delivery.ts, lib/bonus-program.ts, lib/promo-codes.ts) is still plain
// float math with cent-rounding applied at each step. The Decimal migration fixed
// storage-level drift only, not calculation-level drift — see
// docs/superpowers/specs/2026-07-20-money-decimal-storage-design.md for the full
// reasoning. Don't assume "money is Decimal now" means all float-related money bugs
// are gone.

type BulkTier = { quantity: number; pricePerUnit: number }

type CatalogPrice = { price: number; oldPrice: number | null; brand: string; category: string; bulkPricingTiers?: BulkTier[]; bonusRate: number; technicalSpecs: unknown }

/** variantKey names the chosen options (see buildVariantKey); what they cost is read from the product. */
export type LineItemInput = { id: string; quantity: number; price?: number; variantKey?: string }
export type ResolvedLineItem = {
  id: string
  quantity: number
  price: number
  bonusRate: number
  oldPrice?: number | null
  brand?: string
  category?: string
  subcategory?: string
  variantKey?: string
  fromCatalog: boolean
  /** The choice is unknown, leaves a required group open or makes the product free: no order may contain it. */
  invalidVariant?: boolean
}

function sanitizeBulkTiers(value: unknown): BulkTier[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tiers = value
    .filter(
      (t): t is BulkTier =>
        !!t &&
        typeof (t as BulkTier).quantity === 'number' &&
        typeof (t as BulkTier).pricePerUnit === 'number'
    )
    .map((t) => ({ quantity: t.quantity, pricePerUnit: t.pricePerUnit }))
  return tiers.length > 0 ? tiers : undefined
}

/**
 * A checkout line references a product that must not be sold now: inactive, deleted,
 * unknown, or ERP-linked without a valid B2B price. Raised before any promo code,
 * campaign, bulk tier or oldPrice logic runs, so no discount can make it sellable.
 */
export class ProductUnavailableError extends Error {
  constructor(readonly items: string[]) {
    super(`Products unavailable for sale: ${items.join(', ')}`)
    this.name = 'ProductUnavailableError'
  }
}

/** A chosen option does not exist on the product, or a required one is missing (forged or stale cart). */
export class InvalidVariantSelectionError extends Error {
  constructor(readonly items: string[]) {
    super(`Invalid variant selection: ${items.join(', ')}`)
    this.name = 'InvalidVariantSelectionError'
  }
}

/**
 * Fetch authoritative catalog prices for a set of product ids. Only purchasable products
 * (see lib/product-sellability.ts) are returned — anything else has no sale price.
 */
type PricingDb = Pick<ExtendedTransactionClient, 'product' | 'promoCode' | 'keyValueSetting' | 'order' | 'promoCodeRedemption' | 'brandLine' | 'productBrandLine' | '$queryRaw'>

export async function getCatalogPrices(ids: string[], db: PricingDb = prisma): Promise<Map<string, CatalogPrice>> {
  const uniqueIds = [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))]
  if (uniqueIds.length === 0) return new Map()

  const rows = await db.product.findMany({
    where: { id: { in: uniqueIds }, ...PURCHASABLE_PRODUCT_WHERE },
    select: {
      id: true, price: true, oldPrice: true, brand: true, category: true, bulkPricingTiers: true, bonusRate: true,
      isActive: true, isDeleted: true, externalId: true, erpPriceMissing: true, manualPriceApproved: true, manualApprovedPrice: true,
      technicalSpecs: true,
    },
  })

  // Variant links come from the DB rows only (never CMS overrides). A parent with a linked
  // group is never sold itself; a child is sold only through a valid link to a live parent.
  const links = rows.map((row) => {
    const specs = asSpecs(row.technicalSpecs)
    return { row, isParent: isVariantParent({ technicalSpecs: specs }), parentId: getVariantParentId({ technicalSpecs: specs }) }
  })
  const parentIds = [...new Set(links.flatMap((link) => link.parentId ?? []))]
  const parents = parentIds.length === 0 ? [] : await db.product.findMany({
    where: { id: { in: parentIds } },
    select: { id: true, isActive: true, isDeleted: true, technicalSpecs: true },
  })
  const parentById = new Map(parents.map((parent) => [parent.id, parent]))

  const map = new Map<string, CatalogPrice>()
  for (const { row, isParent, parentId } of links) {
    if (isParent) continue
    if (parentId !== undefined) {
      const parent = parentById.get(parentId)
      if (!parent || !isValidVariantLink(parent, row)) continue
    }
    // Authoritative per-row check (the where clause cannot compare price with the
    // approved price): a manual approval only covers the exact approved Product.price.
    if (!isPurchasable({
      isActive: row.isActive ?? true,
      isDeleted: row.isDeleted ?? false,
      externalId: row.externalId ?? null,
      erpPriceMissing: row.erpPriceMissing ?? false,
      manualPriceApproved: row.manualPriceApproved ?? false,
      price: row.price,
      manualApprovedPrice: row.manualApprovedPrice ?? null,
    })) continue
    map.set(row.id, {
      price: toNum(row.price),
      oldPrice: row.oldPrice == null ? null : toNum(row.oldPrice),
      brand: row.brand,
      category: row.category,
      bulkPricingTiers: sanitizeBulkTiers(row.bulkPricingTiers),
      bonusRate: typeof row.bonusRate === 'number' ? row.bonusRate : 0,
      technicalSpecs: row.technicalSpecs,
    })
  }
  return map
}

/**
 * Resolve each line item's unit price from the catalog: the price with the chosen options, or the
 * bulk tier of the quantity, which replaces both.
 * Falls back to the sanitized client price only when the product is missing from the catalog.
 */
export async function resolveLineItems(items: LineItemInput[], db: PricingDb = prisma): Promise<ResolvedLineItem[]> {
  const prices = await getCatalogPrices(items.map((i) => i.id), db)

  return items.map((item) => {
    const quantity = Math.max(0, Math.floor(Number(item.quantity) || 0))
    const catalog = prices.get(item.id)

    if (catalog) {
      const requested = parseVariantKey(item.variantKey)
      const variants = requested && resolveVariantsForSale(catalog, requested)
      const basePrice = calculatePrice(catalog, quantity)
      const price = calculatePrice({ ...catalog, price: variantUnitPrice(catalog.price, variants ?? []) }, quantity)
      const oldPrice = getValidOldPrice(catalog.price, catalog.oldPrice)
      return {
        id: item.id,
        quantity,
        price,
        bonusRate: catalog.bonusRate,
        // Normalized against the base price (not the bulk-tier price) so promo
        // `excludeSaleItems` matches what the storefront shows as a sale. A surcharge moves both prices.
        oldPrice: oldPrice == null ? null : Math.round((oldPrice + price - basePrice) * 100) / 100,
        brand: catalog.brand,
        category: catalog.category,
        subcategory: SUBCATEGORY_BY_PRODUCT_ID[item.id],
        ...(typeof item.variantKey === 'string' && item.variantKey ? { variantKey: item.variantKey } : {}),
        ...(variants ? {} : { invalidVariant: true }),
        fromCatalog: true,
      }
    }

    const fallback = Number(item.price)
    const safePrice = Number.isFinite(fallback) && fallback > 0 ? Math.round(fallback) : 0
    return { id: item.id, quantity, price: safePrice, bonusRate: 0, oldPrice: null, brand: '', category: '', subcategory: '', fromCatalog: false }
  })
}

/** Validate a promo code against the DB and return its discount percentage (0 if invalid). */
export async function getServerPromoDiscountPct(
  code: string | undefined | null,
  subtotal: number,
  db: PricingDb = prisma
): Promise<number> {
  const trimmed = code?.toString().trim()
  if (!trimmed) return 0

  const promo = await db.promoCode.findFirst({
    where: { code: trimmed.toUpperCase(), active: true },
  })
  if (!promo) return 0
  if (promo.minOrder && subtotal < promo.minOrder) return 0
  if (promo.expiresAt && new Date() > promo.expiresAt) return 0
  if (promo.maxUses !== null && promo.usedCount >= promo.maxUses) return 0

  return promo.discount
}

/**
 * Why a company may not use a code with personal limits again, or null. Counts the orders of the whole
 * company, from the site and the API: an API key has no account, and the e-mail in its request is
 * anything the caller writes.
 */
export async function companyPromoRefusal(
  promo: { id: string; perUserLimit: number | null; firstOrderOnly: boolean },
  companyId: string,
  db: PricingDb,
): Promise<'user_limit' | 'first_order_only' | null> {
  if (promo.perUserLimit) {
    const [{ uses }] = await db.$queryRaw<Array<{ uses: number }>>`
      SELECT count(*)::int AS uses FROM "PromoCodeRedemption" r JOIN "Order" o ON o.id = r."orderId"
      WHERE r."promoCodeId" = ${promo.id} AND o."companyId" = ${companyId}
    `
    if (uses >= promo.perUserLimit) return 'user_limit'
  }
  return promo.firstOrderOnly && await db.order.count({ where: { companyId } }) > 0 ? 'first_order_only' : null
}

export type PromoResult = { valid: boolean; discount: number; code?: string; eligibleAmount: number; eligibleIndexes?: number[]; reason?: string; promoId?: string }

export async function evaluatePromoCode(
  code: string | undefined | null,
  items: ResolvedLineItem[],
  customer: { userId?: string | null; email?: string | null; companyId?: string | null } = {},
  db: PricingDb = prisma
): Promise<PromoResult> {
  const trimmed = code?.trim().toUpperCase()
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  if (!trimmed) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'code_required' }
  const promo = await db.promoCode.findFirst({ where: { code: trimmed, active: true } })
  if (!promo) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'invalid' }
  const now = new Date()
  if (promo.startsAt && now < promo.startsAt) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'not_started' }
  if (promo.expiresAt && now > promo.expiresAt) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'expired' }
  if (promo.maxUses !== null && promo.usedCount >= promo.maxUses) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'max_uses' }
  if (subtotal < promo.minOrder) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'min_order' }

  const companyRefusal = customer.companyId ? await companyPromoRefusal(promo, customer.companyId, db) : null
  if (companyRefusal) return { valid: false, discount: 0, eligibleAmount: 0, reason: companyRefusal }
  const identity = customer.companyId ? null : customer.userId ? { userId: customer.userId } : customer.email ? { email: customer.email.toLowerCase() } : null
  if ((promo.perUserLimit || promo.firstOrderOnly) && !identity && !customer.companyId) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'login_required' }
  if (promo.perUserLimit && identity) {
    const count = await db.promoCodeRedemption.count({ where: { promoCodeId: promo.id, ...identity } })
    if (count >= promo.perUserLimit) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'user_limit' }
  }
  if (promo.firstOrderOnly && identity) {
    const count = await db.order.count({ where: customer.userId ? { userId: customer.userId } : { email: customer.email!.toLowerCase() } })
    if (count > 0) return { valid: false, discount: 0, eligibleAmount: 0, reason: 'first_order_only' }
  }

  const scope = promo.appliesTo ?? 'all'
  const excludedProductIds = promo.excludedProductIds ?? []
  const productIds = scope === 'products' ? promo.productIds ?? [] : []
  const brands = scope === 'brands' || scope === 'rules' ? promo.brands ?? [] : []
  const categories = scope === 'categories' || scope === 'rules' ? promo.categories ?? [] : []
  const subcategories = scope === 'rules' ? promo.subcategories ?? [] : []
  // Product lines: effective membership (active links, subtree of the selected lines).
  const brandLineIds = scope === 'brand_lines' || scope === 'rules' ? promo.brandLineIds ?? [] : []
  const brandLines = brandLineIds.length > 0 ? await loadEffectiveBrandLines(db, items.map((item) => item.id)) : null
  const covers = (item: ResolvedLineItem) => {
    if (!item.fromCatalog || excludedProductIds.includes(item.id)) return false
    if (promo.excludeSaleItems && item.oldPrice != null && item.oldPrice > item.price) return false
    if (productIds.length > 0 && !productIds.includes(item.id)) return false
    if (brands.length > 0 && !brands.some((b) => b.toLowerCase() === (item.brand ?? '').toLowerCase())) return false
    if (categories.length > 0 && !categories.includes(item.category ?? '')) return false
    if (subcategories.length > 0 && !subcategories.includes(item.subcategory ?? '')) return false
    if (brandLines && !selectionMatches(brandLineIds, brandLines.get(item.id))) return false
    return scope === 'all' || productIds.length > 0 || brands.length > 0 || categories.length > 0 || subcategories.length > 0 || brandLineIds.length > 0
  }
  const eligibleIndexes = items.flatMap((item, index) => covers(item) ? [index] : [])
  const selected = eligibleIndexes.map((index) => items[index])
  const eligibleAmount = Math.round(selected.reduce((sum, item) => sum + item.price * item.quantity, 0) * 100) / 100
  if (eligibleAmount <= 0) return { valid: false, discount: 0, eligibleAmount, reason: 'no_eligible_items' }
  if (eligibleAmount < promo.minEligibleAmount) return { valid: false, discount: 0, eligibleAmount, reason: 'min_eligible_amount' }
  const value = promo.discountValue ?? promo.discount
  let discount = promo.discountType === 'fixed' ? Math.min(value, eligibleAmount) : calculateDiscount(eligibleAmount, value)
  if (promo.maxDiscount != null) discount = Math.min(discount, promo.maxDiscount)
  discount = Math.round(Math.max(0, discount) * 100) / 100
  return { valid: discount > 0, discount, eligibleAmount, eligibleIndexes, code: promo.code, promoId: promo.id }
}

export type RecomputeInput = {
  items: LineItemInput[]
  promoCode?: string | null
  country?: import('./delivery').DeliveryCountry
  deliveryMethod?: string | null
  bonusSpent?: number | null
  /** Authenticated user's real bonus balance; null/undefined for guests (no bonus allowed). */
  userBonusBalance?: number | null
  userId?: string | null
  email?: string | null
  /** API key orders: personal promo limits are counted for this company instead of userId or email. */
  promoCompanyId?: string | null
}

export type RecomputedPricing = {
  items: ResolvedLineItem[]
  subtotal: number
  discount: number
  tax: number
  delivery: number
  bonusSpent: number
  bonusEarned: number
  total: number
  promoApplied: boolean
  campaignApplied?: boolean
  campaignName?: string
  /** Split of `discount` by line and campaign; indexes match `items`. */
  lineDiscounts?: CampaignLineDiscount[]
  /** Share of `discount` on every line when it comes from a promo code or from one percent campaign alone. */
  discountShares?: number[]
  /** Conditions of the campaigns per line, stored with the order; see CampaignResult. */
  giftRules?: GiftLineRules[]
  lineTerms?: LineTerms[]
}

/** Recompute an order's money fields authoritatively from the catalog. */
export async function recomputeOrderPricing(input: RecomputeInput, db: PricingDb = prisma, vatModel: NewOrderVatModel = NEW_ORDER_VAT_MODEL): Promise<RecomputedPricing> {
  const items = await resolveLineItems(input.items, db)
  // An order may only contain purchasable catalog products. The client-price fallback in
  // resolveLineItems exists for previews; it must never price a real order.
  const unavailable = items.filter((item) => !item.fromCatalog).map((item) => item.id)
  if (unavailable.length > 0) throw new ProductUnavailableError([...new Set(unavailable)])
  const invalidVariants = items.filter((item) => item.invalidVariant).map((item) => item.id)
  if (invalidVariants.length > 0) throw new InvalidVariantSelectionError([...new Set(invalidVariants)])
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)

  const promo = await evaluatePromoCode(input.promoCode, items, { userId: input.userId, email: input.email, companyId: input.promoCompanyId }, db)
  const campaign = await evaluatePromoCampaigns(items, db)
  // A promo code never adds up with campaigns: it replaces all of them when it is worth at least as much.
  const usePromo = promo.valid && promo.discount >= campaign.discount
  const discount = usePromo ? promo.discount : campaign.discount
  const discountShares = !usePromo ? campaign.discountShares
    : discount > 0 && promo.eligibleIndexes ? splitDiscount(discount, items, promo.eligibleIndexes) : undefined

  const delivery = campaign.freeShipping ? 0 : calcDeliveryFee(input.deliveryMethod, subtotal - discount, input.country, await getShippingSettings(db))
  const grandTotal = subtotal - discount + delivery

  // Admin-configured bonus program (rate/caps) — the only authoritative source;
  // never trust a client-supplied config.
  const bonusConfig = await getBonusProgramConfig(db)

  let bonusSpent = 0

  if (bonusConfig.enabled) {
    // Bonus can only be spent by an authenticated user, capped by: real balance,
    // the admin's max-spend-percent of the order, the minimum redemption threshold,
    // and the order total itself.
    const balance = typeof input.userBonusBalance === 'number' ? Math.max(0, input.userBonusBalance) : 0
    const requested = Math.max(0, Math.round(Number(input.bonusSpent) || 0))
    const maxSpendByPercent = eurosToPoints((grandTotal * bonusConfig.maxSpendPercent) / 100)
    bonusSpent =
      balance >= bonusConfig.minPointsToSpend
        ? Math.min(requested, balance, maxSpendByPercent, eurosToPoints(Math.max(0, grandTotal)))
        : 0
  }

  const total = Math.max(0, Math.round((grandTotal - pointsToEuros(bonusSpent)) * 100) / 100)
  // VAT is informational. Use the fixed writer model for new orders; gifts, delivery and points
  // affect line VAT only in the primary release.
  const gifts = usePromo ? [] : giftLineDiscounts(items.length, campaign.lineDiscounts, campaign.giftRules)
  const tax = calculateVatForModel(vatModel, {
    subtotal,
    lines: items.map((item, index) => ({ price: item.price, quantity: item.quantity, giftDiscount: gifts[index] })),
    discount,
    delivery,
    bonusSpent,
  })

  // Forecast only: points are credited when the payment is confirmed (lib/order-bonus.ts),
  // recomputed there with this same formula from the order's final amounts. Base = goods
  // actually paid after all discounts and spent bonuses; delivery never earns.
  const bonusEarned = calcEarnedPointsForPayment({
    items,
    goodsSubtotal: subtotal,
    total,
    delivery,
    config: bonusConfig,
  })

  return {
    items,
    subtotal,
    discount,
    tax,
    delivery,
    bonusSpent,
    bonusEarned,
    total,
    promoApplied: usePromo,
    campaignApplied: campaign.freeShipping || (!usePromo && campaign.discount > 0),
    campaignName: campaign.campaignName,
    ...(!usePromo && campaign.lineDiscounts?.length ? { lineDiscounts: campaign.lineDiscounts } : {}),
    ...(discountShares ? { discountShares } : {}),
    ...(!usePromo && campaign.giftRules?.length ? { giftRules: campaign.giftRules } : {}),
    ...(!usePromo && campaign.lineTerms ? { lineTerms: campaign.lineTerms } : {}),
  }
}
