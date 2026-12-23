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

export type VatModel = 'net' | 'goods' | 'lines'
export type NewOrderVatModel = Exclude<VatModel, 'net'>

/** Release-specific writer mode. Saved orders are always interpreted by their own model.
 * The primary stage 3 release writes 'lines'; the compatible fallback release (PR #184) writes 'goods'. */
export const NEW_ORDER_VAT_MODEL: NewOrderVatModel = 'lines'

type VatOrigin = { vatModel?: VatModel | null; paymentMethod?: string }

/** NULL/absent versions belong to historical writers, including an old application during rollback. */
export function resolveVatModel(order: VatOrigin): VatModel {
  return order.vatModel ?? (hasLegacyPaymentMethod({ paymentMethod: order.paymentMethod ?? '' }) ? 'net' : 'goods')
}

export function isOrderTaxIncluded(order: VatOrigin & Partial<OrderTotals>): boolean {
  return resolveVatModel(order) !== 'net'
}

/** VAT inside one invoice line of `cents` (VAT included): the line less its net amount rounded to the cent, as GrinS books it. */
export function lineVatCents(cents: number): number {
  const net = Math.sign(cents) * Math.round((Math.abs(cents) * 100) / 121)
  return cents - net
}

/** A goods line: price × quantity, less the discounts inside the line: the free units of a gift (100%) and
 *  the second item at a discount. */
export type VatLine = { price: number; quantity: number; giftDiscount?: number; secondItemDiscount?: number }

const cents = (euros: number): number => Math.round(euros * 100)

/**
 * VAT of an order placed under the rules the accountant confirmed on GrinS invoices (22.12.2026, final 23.12.2026):
 * the VAT of every line, rounded by the line amount, added up. Lines: every product, less its gift units and its
 * second-item discount; the rest of the order discount (promo code, also one for some products, percentage, manual)
 * as one negative ATL line; delivery; spent points as a negative ATL line.
 */
export type VatBreakdown = {
  goods: Array<{ gross: number; vat: number; giftDiscount: number; secondItemDiscount: number }>
  discount: { gross: number; vat: number }
  delivery: { gross: number; vat: number }
  bonus: { gross: number; vat: number }
  /** Tax-only cent reconciliation when independent line rounding would exceed the remaining taxable amount. */
  roundingVat: number
  vat: number
  gross: number
}

export function calculateVatBreakdown(input: { lines: VatLine[]; discount: number; delivery: number; bonusSpent?: number }): VatBreakdown {
  let inLineCents = 0
  const goods = input.lines.map(({ price, quantity, giftDiscount = 0, secondItemDiscount = 0 }) => {
    const gift = cents(giftDiscount)
    const secondItem = cents(secondItemDiscount)
    inLineCents += gift + secondItem
    const gross = cents(price) * quantity - gift - secondItem
    return { gross: gross / 100, vat: lineVatCents(gross) / 100, giftDiscount: gift / 100, secondItemDiscount: secondItem / 100 }
  })
  const discount = inLineCents - cents(input.discount)
  const delivery = cents(input.delivery)
  const bonus = 0 - cents(pointsToEuros(input.bonusSpent ?? 0))
  const gross = goods.reduce((sum, line) => sum + cents(line.gross), 0) + discount + delivery + bonus
  if (gross < 0) throw new RangeError('Discounts and bonus points exceed the order amount')
  const rawVat = goods.reduce((sum, line) => sum + cents(line.vat), 0) +
    lineVatCents(discount) + lineVatCents(delivery) + lineVatCents(bonus)
  // Keep the GrinS per-line rounding. At the boundary, reconcile explicitly:
  // a zero gross amount has zero VAT; a positive residual cannot have negative
  // tax or be made up entirely of tax. Show the difference in the document.
  const roundingVat = gross === 0 || rawVat < 0 || rawVat >= gross ? lineVatCents(gross) - rawVat : 0
  return {
    goods,
    discount: { gross: discount / 100, vat: lineVatCents(discount) / 100 },
    delivery: { gross: delivery / 100, vat: lineVatCents(delivery) / 100 },
    bonus: { gross: bonus / 100, vat: lineVatCents(bonus) / 100 },
    roundingVat: roundingVat / 100,
    vat: (rawVat + roundingVat) / 100,
    gross: gross / 100,
  }
}

export function calculateOrderVat(input: Parameters<typeof calculateVatBreakdown>[0]): number {
  return calculateVatBreakdown(input).vat
}

/** New-order preview and persistence share the selected release model. */
export function calculateVatForModel(model: NewOrderVatModel, input: Parameters<typeof calculateVatBreakdown>[0] & { subtotal: number }): number {
  return model === 'goods'
    ? extractVat((cents(input.subtotal) - cents(input.discount)) / 100)
    : calculateOrderVat(input)
}

export type GiftSplit = {
  lineDiscounts?: ReadonlyArray<{ index: number; campaignId: string; discount: number }>
  giftRules?: ReadonlyArray<{ index: number; rules: ReadonlyArray<{ campaignId: string }> }>
  lineTerms?: ReadonlyArray<{ index: number; terms: ReadonlyArray<{ type: string; campaignId: string }> }>
}

/**
 * Discounts inside every line of a priced order, in euros: gift campaigns and the second item at a discount.
 * A line with a campaign discount but no conditions is a second-item line: of all campaign results, only a
 * second-item split leaves its conditions out (see withCampaignSplit and the order edit, which reads it so).
 */
export function inLineDiscounts(count: number, split: GiftSplit): Array<Required<Pick<VatLine, 'giftDiscount' | 'secondItemDiscount'>>> {
  const result = Array.from({ length: count }, () => ({ giftDiscount: 0, secondItemDiscount: 0 }))
  for (const { index, campaignId, discount } of split.lineDiscounts ?? []) {
    if (index < 0 || index >= count) continue
    const rules = split.giftRules?.filter((line) => line.index === index).flatMap((line) => line.rules) ?? []
    const terms = split.lineTerms?.filter((line) => line.index === index).flatMap((line) => line.terms) ?? []
    const line = result[index]
    if (rules.some((rule) => rule.campaignId === campaignId)) line.giftDiscount = (cents(line.giftDiscount) + cents(discount)) / 100
    else if (rules.length + terms.length === 0 || terms.some((term) => term.type === 'second_item' && term.campaignId === campaignId)) {
      line.secondItemDiscount = (cents(line.secondItemDiscount) + cents(discount)) / 100
    }
  }
  return result
}

type StoredLine = {
  promotionDiscount?: number
  promotionId?: string
  promotions?: ReadonlyArray<{ campaignId: string; discount: number }>
  promotionRules?: ReadonlyArray<{ campaignId: string }>
  promotionTerms?: ReadonlyArray<{ type: string; campaignId: string }>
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

/** Second-item discount of a stored order line, read like inLineDiscounts reads a priced order. */
export function secondItemDiscountOf(line: StoredLine): number {
  if (!line.promotionRules?.length && !line.promotionTerms?.length) return line.promotionId ? line.promotionDiscount ?? 0 : 0
  const secondItem = new Set((line.promotionTerms ?? []).filter(({ type }) => type === 'second_item').map(({ campaignId }) => campaignId))
  if (secondItem.size === 0) return 0
  if (line.promotions?.length) {
    return line.promotions.reduce((sum, { campaignId, discount }) => sum + (secondItem.has(campaignId) ? cents(discount) : 0), 0) / 100
  }
  return line.promotionId && secondItem.has(line.promotionId) ? line.promotionDiscount ?? 0 : 0
}

/** A stored order line as a VAT line. */
export function storedVatLine(item: StoredLine & { price: number; quantity: number }): VatLine {
  return { price: item.price, quantity: item.quantity, giftDiscount: giftDiscountOf(item), secondItemDiscount: secondItemDiscountOf(item) }
}

type StoredOrder = OrderTotals & VatOrigin & {
  paymentProvider?: string | null
  paymentMethod: string
  items?: ReadonlyArray<StoredLine & { price: number; quantity: number }>
}

/** VAT of a stored order by the stage 3 rules, from its own lines. */
export function storedVatBreakdown(order: StoredOrder): VatBreakdown {
  return calculateVatBreakdown({
    lines: (order.items ?? []).map(storedVatLine),
    discount: order.discount,
    delivery: order.delivery,
    bonusSpent: order.bonusSpent,
  })
}

export type OrderVat = {
  /** `net`: imported from the old shop, VAT on top. `goods`: placed before stage 3, VAT of the goods only.
   *  `lines`: VAT of every line, delivery and points included, stored when the order was placed. */
  model: VatModel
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

/** The saved model controls every financial reader; only legacy goods VAT is derived for display. */
export function orderVat(order: StoredOrder): OrderVat {
  const goods = Math.round((order.subtotal - order.discount) * 100) / 100
  const total = cents(order.total)
  const model = resolveVatModel(order)
  if (model === 'net') {
    return { model, included: false, vat: order.tax, goodsWithoutVat: goods, withoutVat: (total - cents(order.tax)) / 100, deliveryVat: 0 }
  }
  if (model === 'goods') {
    const goodsVat = extractVat(goods)
    return {
      model, included: true, vat: goodsVat, goodsWithoutVat: Math.round((goods - goodsVat) * 100) / 100,
      withoutVat: (total - cents(goodsVat)) / 100, deliveryVat: 0,
    }
  }
  const withoutVat = (total - cents(order.tax)) / 100
  return { model, included: true, vat: order.tax, goodsWithoutVat: withoutVat, withoutVat, deliveryVat: lineVatCents(cents(order.delivery)) / 100 }
}
