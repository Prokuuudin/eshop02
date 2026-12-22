import { Prisma } from '@/generated/prisma/client'
import type { Order as PrismaOrder } from '@/generated/prisma/client'
import { toNum } from './decimal'
import { NEW_ORDER_VAT_MODEL, resolveVatModel } from './tax'
import { toCents } from '@/lib/second-item-discount'
import type { ServerOrder, ServerOrderItem, ServerOrderLegalDetails, ServerPaymentStatus } from './orders-data-types'
import type { SelectedVariant } from '@/data/products'
import type { CampaignResult } from '@/lib/promo-campaigns'

/** Product columns an order line snapshot is built from (plus technicalSpecs for variant validation). */
export const ORDER_ITEM_SNAPSHOT_SELECT = {
  id: true, title: true, brand: true, image: true, category: true, rating: true, stock: true, sku: true, technicalSpecs: true,
} as const

export type OrderItemSnapshotProduct = {
  id: string
  title: string
  brand: string
  image: string | null
  category: string
  rating: number
  stock: number
  sku: string | null
}

/**
 * Order line snapshot taken from the DB product row. Price and quantity are decided by the
 * server (catalog pricing / staff edit); nothing descriptive is taken from the request body.
 */
export function buildOrderItemSnapshot(
  product: OrderItemSnapshotProduct,
  line: { quantity: number; price: number; lineKey?: string; variantLabel?: string; selectedVariants?: SelectedVariant[] },
): ServerOrderItem {
  return {
    id: product.id,
    title: product.title,
    brand: product.brand,
    image: product.image ?? '',
    category: product.category,
    price: line.price,
    rating: product.rating,
    stock: product.stock,
    quantity: line.quantity,
    ...(product.sku ? { sku: product.sku } : {}),
    ...(line.lineKey ? { lineKey: line.lineKey } : {}),
    ...(line.variantLabel ? { variantLabel: line.variantLabel } : {}),
    ...(line.selectedVariants?.length ? { selectedVariants: line.selectedVariants } : {}),
  }
}

/** Adds the share of a promo code, percent or manual discount, which has no units or rules of its own. */
export function withDiscountShare(item: ServerOrderItem, share: number | undefined): ServerOrderItem {
  return share && share > 0 ? { ...item, promotionDiscount: share } : item
}

/** Campaign discounts and conditions of a priced order; indexes match its lines. */
export type CampaignSplit = Pick<CampaignResult, 'lineDiscounts' | 'giftRules' | 'lineTerms'> & { discountShares?: number[] }

/** Whether campaigns of different kinds share the discount; the same for every line, so it is found once per order. */
const mixedSplits = new WeakMap<CampaignSplit, boolean>()
function isMixedSplit(pricing: CampaignSplit): boolean {
  const known = mixedSplits.get(pricing)
  if (known !== undefined) return known
  const gifts = new Set<string>()
  for (const { rules } of pricing.giftRules ?? []) for (const { campaignId } of rules) gifts.add(campaignId)
  const mixed = !!pricing.lineTerms && !!pricing.lineDiscounts?.some((line) => !gifts.has(line.campaignId))
  mixedSplits.set(pricing, mixed)
  return mixed
}

/** Adds the discount of the line at `index` of a priced order, whoever placed it: customer, staff or API. */
export function withCampaignSplit(item: ServerOrderItem, index: number, pricing: CampaignSplit): ServerOrderItem {
  const rules = pricing.giftRules?.find((line) => line.index === index)?.rules
  const terms = pricing.lineTerms?.find((line) => line.index === index)?.terms
  const result: ServerOrderItem = {
    ...withDiscountShare(item, pricing.discountShares?.[index]),
    ...(rules?.length ? { promotionRules: rules } : {}),
    ...(terms?.length ? { promotionTerms: terms } : {}),
  }
  const discounts = (pricing.lineDiscounts ?? []).filter((line) => line.index === index && line.discount > 0)
  if (discounts.length === 0) return result

  result.promotionDiscount = discounts.reduce((sum, line) => sum + toCents(line.discount), 0) / 100
  // One kind of campaign keeps the fields it always had; a single campaign id would be wrong for a mix.
  const mixed = isMixedSplit(pricing)
  if (!mixed) {
    result.promotionDiscountedUnits = discounts.reduce((sum, line) => sum + line.discountedUnits, 0)
    result.promotionId = discounts[0].campaignId
  }
  if (mixed || discounts.length > 1) {
    result.promotions = discounts.map(({ campaignId, discountedUnits, discount }) => ({ campaignId, units: discountedUnits, discount }))
  }
  return result
}

/** Takes the whole discount split over from a line that has not changed. */
export function copyCampaignSplit(item: ServerOrderItem, from: ServerOrderItem): ServerOrderItem {
  const { promotionDiscount, promotionDiscountedUnits, promotionId, promotionRules, promotionTerms, promotions } = from
  return {
    ...item,
    ...(promotionDiscount === undefined ? {} : { promotionDiscount }),
    ...(promotionDiscountedUnits === undefined ? {} : { promotionDiscountedUnits }),
    ...(promotionId === undefined ? {} : { promotionId }),
    ...(promotionRules ? { promotionRules } : {}),
    ...(promotionTerms ? { promotionTerms } : {}),
    ...(promotions ? { promotions } : {}),
  }
}

export function mapDbToServerOrder(row: PrismaOrder): ServerOrder {
  return {
    id: row.id,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    items: row.items as ServerOrderItem[],
    legalDetails: (row as Record<string, unknown>).legalDetails as ServerOrderLegalDetails ?? undefined,
    subtotal: toNum(row.subtotal),
    tax: toNum(row.tax),
    vatModel: resolveVatModel(row),
    delivery: toNum(row.delivery),
    deliveryLocation: (row.deliveryLocation as ServerOrder['deliveryLocation']) ?? undefined,
    deliveryLocationId: (row.deliveryLocation as ServerOrder['deliveryLocation'])?.id,
    deliveryMethod: row.deliveryMethod,
    pickupStoreId: row.pickupStoreId ?? undefined,
    paymentMethod: row.paymentMethod,
    promoCode: row.promoCode ?? undefined,
    discount: toNum(row.discount),
    total: toNum(row.total),
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    customerComment: row.customerComment ?? undefined,
    address: row.address,
    city: row.city,
    trackingNumber: row.trackingNumber ?? undefined,
    trackingUrl: row.trackingUrl ?? undefined,
    labelUrl: row.labelUrl ?? undefined,
    shipmentCarrier: row.shipmentCarrier ?? undefined,
    country: row.country as ServerOrder['country'],
    postalCode: row.postalCode ?? undefined,
    bonusSpent: row.bonusSpent ?? undefined,
    bonusEarned: row.bonusEarned ?? undefined,
    paymentStatus: (row.paymentStatus as ServerPaymentStatus) ?? 'unpaid',
    paymentProvider: row.paymentProvider === 'manual' || row.paymentProvider === 'paysera' || row.paymentProvider === 'paypal' ? row.paymentProvider : undefined,
    paymentSessionId: row.paymentSessionId ?? undefined,
    stockReservationStatus: row.stockReservationStatus as ServerOrder['stockReservationStatus'],
    stockReservedUntil: row.stockReservedUntil?.toISOString(),
    stockReleasedAt: row.stockReleasedAt?.toISOString(),
    language: (row as Record<string, unknown>).language as string ?? 'ru',
    userId: row.userId ?? undefined,
    companyId: row.companyId ?? undefined,
    checkoutKey: row.checkoutKey ?? undefined,
  }
}

export function buildOrderData(order: Omit<ServerOrder, 'id'>): Omit<Prisma.OrderUncheckedCreateInput, 'id'> {
  return {
    createdAt: new Date(order.createdAt),
    items: order.items,
    legalDetails: order.legalDetails ?? Prisma.DbNull,
    subtotal: order.subtotal,
    tax: order.tax,
    vatModel: order.vatModel ?? NEW_ORDER_VAT_MODEL,
    delivery: order.delivery,
    deliveryLocation: order.deliveryLocation ?? Prisma.DbNull,
    deliveryMethod: order.deliveryMethod,
    pickupStoreId: order.pickupStoreId ?? null,
    paymentMethod: order.paymentMethod,
    promoCode: order.promoCode ?? null,
    discount: order.discount,
    total: order.total,
    firstName: order.firstName,
    lastName: order.lastName,
    email: order.email,
    phone: order.phone,
    customerComment: order.customerComment ?? null,
    address: order.address,
    city: order.city,
    country: order.country ?? 'LV',
    postalCode: order.postalCode ?? null,
    bonusSpent: order.bonusSpent ?? null,
    bonusEarned: order.bonusEarned ?? null,
    paymentStatus: order.paymentStatus ?? 'unpaid',
    paymentProvider: order.paymentProvider ?? null,
    paymentSessionId: order.paymentSessionId ?? null,
    stockReservationStatus: order.stockReservationStatus ?? 'committed',
    stockReservedUntil: order.stockReservedUntil ? new Date(order.stockReservedUntil) : null,
    stockReleasedAt: order.stockReleasedAt ? new Date(order.stockReleasedAt) : null,
    language: order.language ?? 'ru',
    userId: order.userId ?? null,
    companyId: order.companyId ?? null,
    checkoutKey: order.checkoutKey ?? null,
  }
}
