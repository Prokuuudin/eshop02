import { calcDeliveryFee } from '@/lib/delivery'
import { isOrderTaxIncluded } from '@/lib/tax'
import { pointsToEuros } from '@/lib/bonus-program'
import type { Order } from '@/lib/orders-store'

import type { useAdminOrdersPage } from './useAdminOrdersPage'

type State = ReturnType<typeof useAdminOrdersPage>

const linesChanged = (order: Order, items: State['editItems']): boolean => items.length !== order.items.length
  || items.some((item, index) => item.id !== order.items[index].id || item.quantity !== order.items[index].quantity)

const hasTerms = (order: Order): boolean => order.items.some((item) => item.promotionTerms?.length)

/**
 * The server recalculates a second-item discount when the lines of such an order change
 * (lib/orders-data-store.ts), so the preview below cannot show its final amount.
 */
export function willRecalculateSecondItemDiscount(order: Order, items: State['editItems']): boolean {
  return order.items.some((item) => item.promotionId && !item.promotionRules) && !hasTerms(order) && linesChanged(order, items)
}

/** The same for several campaigns without a gift: they follow the conditions stored with the lines. */
export function willRecalculateCampaigns(order: Order, items: State['editItems']): boolean {
  return hasTerms(order) && !order.items.some((item) => item.promotionRules?.length) && linesChanged(order, items)
}

/** The same for free units and everything else in such an order. */
export function willRecalculateGift(order: Order, items: State['editItems']): boolean {
  return order.items.some((item) => item.promotionRules?.length) && linesChanged(order, items)
}

export function calculateOrderEditSummary(
  order: Order,
  items: State['editItems'],
  deliveryMethod: string,
  settings?: import('@/lib/commerce-settings').CommerceSettings,
): { subtotal: number; delivery: number; discount: number; total: number } {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  const originalDiscountRatio = order.subtotal > 0 ? order.discount / order.subtotal : 0
  const discount = order.promoCode && originalDiscountRatio > 0
    ? Math.round(subtotal * originalDiscountRatio * 100) / 100
    : order.discount
  const delivery = calcDeliveryFee(deliveryMethod, subtotal - discount, order.country, settings)
  const total = Math.max(0, subtotal - discount + delivery - pointsToEuros(order.bonusSpent ?? 0) + (isOrderTaxIncluded(order) ? 0 : order.tax))
  return { subtotal, delivery, discount, total }
}
