// Product prices are VAT-inclusive (Latvia VAT 21%). Cart/checkout totals must not
// add tax on top of the subtotal again — this only extracts the VAT portion already
// baked into the price, for informational display (invoices, order summaries).
import { pointsToEuros } from './bonus-program'
import { hasLegacyPaymentMethod } from './order-origin'

export const VAT_RATE = 0.21

export function extractVat(grossAmount: number): number {
  return Math.round((grossAmount - grossAmount / (1 + VAT_RATE)) * 100) / 100
}

type OrderTotals = {
  subtotal: number
  discount: number
  delivery: number
  tax: number
  total: number
  bonusSpent?: number
}

/**
 * Orders placed before catalog prices became VAT-inclusive stored `tax` as an amount
 * added on top of `subtotal` to reach `total`. Orders placed after store `tax` as
 * informational only (VAT already inside `subtotal`). There's no separate flag for
 * this (no schema change) — each order already "declares" which model it used, since
 * only one of the two reconstructs its own stored `total`. Pick whichever fits.
 */
export function isOrderTaxIncluded(order: OrderTotals): boolean {
  const bonusSpent = pointsToEuros(order.bonusSpent ?? 0)
  const withoutTax = order.subtotal - order.discount + order.delivery - bonusSpent
  const withTaxAdded = withoutTax + order.tax
  return Math.abs(order.total - Math.max(0, withoutTax)) <= Math.abs(order.total - Math.max(0, withTaxAdded))
}

/** VAT inside one invoice line of `cents` (VAT included): the line less its net amount rounded to the cent, as GrinS books it. */
export function lineVatCents(cents: number): number {
  const net = Math.sign(cents) * Math.round((Math.abs(cents) * 100) / 121)
  return cents - net
}

/** A goods line: price × quantity, less the free units of a gift (a 100% discount inside the line). */
export type VatLine = { price: number; quantity: number; giftDiscount?: number }

const cents = (euros: number): number => Math.round(euros * 100)

/**
 * VAT of an order placed under the rules the accountant confirmed on GrinS invoices (22.12.2026): the VAT of every
 * line, rounded by the line amount, added up. Lines: every product, less its gift units; the rest of the order
 * discount (promo code, percentage, manual) as one negative ATL line; delivery; spent points as a negative ATL line.
 */
export function calculateOrderVat(input: { lines: VatLine[]; discount: number; delivery: number; bonusSpent?: number }): number {
  let giftCents = 0
  let vat = 0
  for (const { price, quantity, giftDiscount = 0 } of input.lines) {
    giftCents += cents(giftDiscount)
    vat += lineVatCents(cents(price) * quantity - cents(giftDiscount))
  }
  vat -= lineVatCents(cents(input.discount) - giftCents)
  vat += lineVatCents(cents(input.delivery))
  vat -= lineVatCents(cents(pointsToEuros(input.bonusSpent ?? 0)))
  return vat / 100
}

export type GiftSplit = {
  lineDiscounts?: ReadonlyArray<{ index: number; campaignId: string; discount: number }>
  giftRules?: ReadonlyArray<{ index: number; rules: ReadonlyArray<{ campaignId: string }> }>
}

/** Discount of the gift campaigns on every line of a priced order, in euros. */
export function giftLineDiscounts(count: number, lineDiscounts: GiftSplit['lineDiscounts'], giftRules: GiftSplit['giftRules']): number[] {
  const gifts = new Set((giftRules ?? []).flatMap(({ rules }) => rules.map(({ campaignId }) => campaignId)))
  const result = Array.from({ length: count }, () => 0)
  for (const { index, campaignId, discount } of lineDiscounts ?? []) {
    if (gifts.has(campaignId) && index >= 0 && index < count) result[index] = (cents(result[index]) + cents(discount)) / 100
  }
  return result
}

type StoredLine = {
  promotionDiscount?: number
  promotionId?: string
  promotions?: ReadonlyArray<{ campaignId: string; discount: number }>
  promotionRules?: ReadonlyArray<{ campaignId: string }>
}

/** Gift discount of a stored order line (see withCampaignSplit): the part of its discount that gift campaigns give. */
export function giftDiscountOf(line: StoredLine): number {
  const gifts = new Set((line.promotionRules ?? []).map(({ campaignId }) => campaignId))
  if (gifts.size === 0) return 0
  if (line.promotions?.length) {
    return line.promotions.reduce((sum, { campaignId, discount }) => sum + (gifts.has(campaignId) ? cents(discount) : 0), 0) / 100
  }
  return line.promotionId && gifts.has(line.promotionId) ? line.promotionDiscount ?? 0 : 0
}

type StoredOrder = OrderTotals & {
  paymentProvider?: string | null
  paymentMethod: string
  items?: ReadonlyArray<StoredLine & { price: number; quantity: number }>
}

/** VAT of a stored order by the stage 3 rules, from its own lines. */
export function storedOrderVat(order: StoredOrder): number {
  return calculateOrderVat({
    lines: (order.items ?? []).map((item) => ({ price: item.price, quantity: item.quantity, giftDiscount: giftDiscountOf(item) })),
    discount: order.discount,
    delivery: order.delivery,
    bonusSpent: order.bonusSpent,
  })
}

export type OrderVat = {
  /** `net`: imported from the old shop, VAT on top. `goods`: placed before stage 3, VAT of the goods only.
   *  `lines`: VAT of every line, delivery and points included, stored when the order was placed. */
  model: 'net' | 'goods' | 'lines'
  /** The VAT is a part of the prices and must never be shown as one more addend of the total. */
  included: boolean
  vat: number
  /** Goods after the discount less their VAT (`net`, `goods`). */
  goodsWithoutVat: number
  /** The whole amount to pay less the VAT. */
  withoutVat: number
  /** VAT of the delivery inside `vat`; 0 where delivery is outside it. */
  deliveryVat: number
}

/**
 * VAT of an order for every screen, invoice and report, under the model the order was placed with. No date and no
 * column tell the models apart: the stored amounts do. The goods-only formula of before is frozen, so an order whose
 * stored VAT equals it keeps that model (an order of the new rules with the same VAT shows the same amount anyway).
 * Staff orders of before stored no VAT at all; an order of the new rules stores 0 only when its lines have none.
 * Only money fields are read, so editing an address or a note never changes the model.
 */
export function orderVat(order: StoredOrder): OrderVat {
  const goods = Math.round((order.subtotal - order.discount) * 100) / 100
  const total = cents(order.total)
  // Imported prices remain net even when the stored VAT is zero or the provider changes.
  if (hasLegacyPaymentMethod(order) || !isOrderTaxIncluded(order)) {
    return { model: 'net', included: false, vat: order.tax, goodsWithoutVat: goods, withoutVat: (total - cents(order.tax)) / 100, deliveryVat: 0 }
  }
  const goodsVat = extractVat(goods)
  const stored = cents(order.tax)
  if (stored === cents(goodsVat) || (stored === 0 && (!order.items?.length || cents(storedOrderVat(order)) !== 0))) {
    return {
      model: 'goods', included: true, vat: goodsVat, goodsWithoutVat: Math.round((goods - goodsVat) * 100) / 100,
      withoutVat: (total - cents(goodsVat)) / 100, deliveryVat: 0,
    }
  }
  const withoutVat = (total - stored) / 100
  return { model: 'lines', included: true, vat: order.tax, goodsWithoutVat: withoutVat, withoutVat, deliveryVat: lineVatCents(cents(order.delivery)) / 100 }
}
