import type { CartItem } from './cart-store'
import { isLineSelected } from './cart-selection-store'
import { calcEarnedPointsForPayment, DEFAULT_BONUS_PROGRAM_CONFIG, type PaymentEarnConfig } from './bonus-program'
import { calculatePrice, getWholesaleOrderGuard } from './customer-segmentation'
import { extractVat } from './tax'

type CartDrawerSummary = {
  selectedItems: CartItem[]
  selectedItemIds: string[]
  bonusToEarn: number
  subtotal: number
  tax: number
  netSubtotal: number
  finalTotal: number
  discount: number
  wholesaleGuard: ReturnType<typeof getWholesaleOrderGuard>
  checkoutHref: string
}

export function getCartDrawerSummary(
  items: CartItem[],
  deselectedLineKeys: string[],
  campaignDiscount = 0,
  bonusConfig: PaymentEarnConfig = DEFAULT_BONUS_PROGRAM_CONFIG
): CartDrawerSummary {
  const selectedItems = items.filter((item) => isLineSelected(deselectedLineKeys, item.lineKey))
  const selectedItemIds = selectedItems.map((item) => item.lineKey)
  const subtotal = selectedItems.reduce(
    (sum, item) => sum + calculatePrice(item, item.quantity) * item.quantity,
    0
  )
  const discount = Number.isFinite(campaignDiscount) ? Math.min(subtotal, Math.max(0, campaignDiscount)) : 0
  const finalTotal = Math.round((subtotal - discount) * 100) / 100
  const tax = extractVat(finalTotal)
  // Delivery is not known in the cart and never earns points.
  const bonusToEarn = calcEarnedPointsForPayment({
    items: selectedItems.map((item) => ({
      price: calculatePrice(item, item.quantity),
      quantity: item.quantity,
      bonusRate: item.bonusRate,
    })),
    goodsSubtotal: subtotal,
    total: finalTotal,
    delivery: 0,
    config: bonusConfig,
  })

  return {
    selectedItems,
    selectedItemIds,
    bonusToEarn,
    subtotal,
    tax,
    netSubtotal: finalTotal - tax,
    finalTotal,
    discount,
    wholesaleGuard: getWholesaleOrderGuard(subtotal),
    checkoutHref: selectedItemIds.length > 0
      ? `/checkout?items=${encodeURIComponent(selectedItemIds.join(','))}`
      : '/checkout',
  }
}
