import { calcDeliveryFee } from '@/lib/delivery'
import { isOrderTaxIncluded } from '@/lib/tax'
import type { Order } from '@/lib/orders-store'

import type { useAdminOrdersPage } from './useAdminOrdersPage'

type State = ReturnType<typeof useAdminOrdersPage>

const linesChanged = (order: Order, items: State['editItems']): boolean => items.length !== order.items.length
  || items.some((item, index) => item.id !== order.items[index].id || item.quantity !== order.items[index].quantity)

/**
 * The server recalculates a second-item discount when the lines of such an order change
 * (lib/orders-data-store.ts), so the preview below cannot show its final amount.
 */
export function willRecalculateSecondItemDiscount(order: Order, items: State['editItems']): boolean {
  return order.items.some((item) => item.promotionId && !item.promotionRules) && linesChanged(order, items)
}

/** The same for free units: they follow the rules stored with the lines. */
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
  const total = Math.max(0, subtotal - discount + delivery + (isOrderTaxIncluded(order) ? 0 : order.tax))
  return { subtotal, delivery, discount, total }
}
