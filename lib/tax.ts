// Product prices are VAT-inclusive (Latvia VAT 21%). Cart/checkout totals must not
// add tax on top of the subtotal again — this only extracts the VAT portion already
// baked into the price, for informational display (invoices, order summaries).
import { pointsToEuros } from './bonus-program'
import { isLegacyImportedOrder } from './order-origin'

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

/**
 * VAT of the order's goods for display, under the pricing model the order was placed with.
 * `included`: the VAT is a part of the prices, so it must never be shown as one more addend of the
 * total. An order imported from the old shop keeps its stored VAT, which stands on top of net prices.
 */
export function orderVat(order: OrderTotals & { paymentProvider?: string | null; paymentMethod: string }): {
  included: boolean
  vat: number
  goodsWithoutVat: number
} {
  const goods = Math.round((order.subtotal - order.discount) * 100) / 100
  // Without a stored VAT the amounts of an imported order fit both models; its prices are net anyway.
  if (!isOrderTaxIncluded(order) || (order.tax === 0 && isLegacyImportedOrder(order))) {
    return { included: false, vat: order.tax, goodsWithoutVat: goods }
  }
  const vat = extractVat(goods)
  return { included: true, vat, goodsWithoutVat: Math.round((goods - vat) * 100) / 100 }
}
