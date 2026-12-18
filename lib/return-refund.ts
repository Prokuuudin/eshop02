import { buyXGetYGroupKey, recalculateGiftRules, type BuyXGetYRule } from '@/lib/buy-x-get-y'
import { buildVariantKey } from '@/lib/product-variants'
import { toCents } from '@/lib/second-item-discount'

/**
 * Money side of a return. The amount is the difference between what the customer paid for the
 * goods and what the goods they keep would have cost under the conditions of the same order, so
 * a free unit brings no money and all returns of an order together never exceed the payment.
 * Pure, integer cents inside.
 */

export type RefundOrderItem = {
  id: string
  price: number
  quantity: number
  lineKey?: string
  selectedVariants?: Array<{ groupName: string; value: string }>
  promotionDiscount?: number
  promotionDiscountedUnits?: number
  promotionId?: string
  promotionRules?: BuyXGetYRule[]
}

export type RefundOrder = {
  items: RefundOrderItem[]
  discount: number
  delivery: number
  total: number
  paymentStatus?: string
}

export type ReturnRow = { productId: string; quantity: number; lineKey?: string }

/** Goods at their prices minus the discount the kept units are entitled to. */
function keptValueCents(order: RefundOrder, kept: readonly number[]): number {
  const { items } = order
  const gross = items.reduce((sum, item, index) => sum + toCents(item.price) * kept[index], 0)
  const orderDiscount = toCents(order.discount)
  let discount: number
  if (items.some((item) => item.promotionRules?.length)) {
    discount = recalculateGiftRules(items.map((item, index) => ({
      index, key: buyXGetYGroupKey(item.id, buildVariantKey(item.selectedVariants)), quantity: kept[index], price: item.price, rules: item.promotionRules,
    }))).discountCents
  } else if (items.some((item) => (item.promotionDiscount ?? 0) > 0)) {
    discount = items.reduce((sum, item, index) => sum + (item.quantity > 0 ? Math.round(toCents(item.promotionDiscount ?? 0) * kept[index] / item.quantity) : 0), 0)
  } else {
    const full = items.reduce((sum, item) => sum + toCents(item.price) * item.quantity, 0)
    discount = full > 0 ? Math.round(orderDiscount * gross / full) : 0
  }
  return gross - Math.min(discount, orderDiscount, gross)
}

/**
 * Refund that is still due once `returned` units (one number per order line, earlier returns
 * included) are back and `refundedBefore` was already promised or paid for the earlier ones.
 * Spent bonus points lower the amount: only the part paid in money is refunded.
 */
export function calculateReturnRefund(input: {
  order: RefundOrder
  returned: readonly number[]
  refundedBefore: number
}): number {
  const { order } = input
  if (order.paymentStatus === 'refunded') return 0
  const gross = order.items.reduce((sum, item) => sum + toCents(item.price) * item.quantity, 0)
  const goods = gross - Math.min(toCents(order.discount), gross)
  const paid = Math.min(goods, Math.max(0, toCents(order.total) - toCents(order.delivery)))
  if (goods <= 0 || paid <= 0) return 0
  const kept = order.items.map((item, index) => Math.max(0, item.quantity - input.returned[index]))
  const due = Math.round(Math.max(0, goods - keptValueCents(order, kept)) * paid / goods)
  return Math.max(0, due - toCents(input.refundedBefore)) / 100
}

/**
 * Finds the order lines of returned units. Rows with a line key are placed first; rows saved
 * before line keys were stored take the remaining units of their product.
 */
export function allocateReturnUnits(
  items: ReadonlyArray<Pick<RefundOrderItem, 'id' | 'quantity' | 'lineKey'>>,
  rows: readonly ReturnRow[],
): { ok: true; units: number[] } | { ok: false; error: 'item_not_in_order' | 'quantity_exceeds_order'; productId: string } {
  const units = items.map(() => 0)
  for (const row of [...rows].sort((a, b) => Number(!a.lineKey) - Number(!b.lineKey))) {
    const lines = items.flatMap((item, index) => item.id === row.productId && (!row.lineKey || (item.lineKey || item.id) === row.lineKey) ? [index] : [])
    if (lines.length === 0) return { ok: false, error: 'item_not_in_order', productId: row.productId }
    let left = row.quantity
    for (const index of lines) {
      const taken = Math.min(left, items[index].quantity - units[index])
      units[index] += taken
      left -= taken
    }
    if (left > 0) return { ok: false, error: 'quantity_exceeds_order', productId: row.productId }
  }
  return { ok: true, units }
}

const isReturnRow = (row: unknown): row is ReturnRow => {
  const { productId, quantity } = (row ?? {}) as Partial<ReturnRow>
  return typeof productId === 'string' && productId !== '' && Number.isInteger(quantity) && (quantity as number) > 0
}

/** Checks the rows of a return against the other returns of the order and calculates its refund. */
export function evaluateReturn(
  order: RefundOrder,
  rows: readonly ReturnRow[],
  earlier: ReadonlyArray<{ items: unknown; refundAmount: number }>,
): { ok: true; refundAmount: number } | Extract<ReturnType<typeof allocateReturnUnits>, { ok: false }> {
  const earlierRows = earlier.flatMap((other) => (Array.isArray(other.items) ? other.items as unknown[] : []).filter(isReturnRow))
    // The lines of an unpaid order may have been edited since.
    .filter((row) => order.items.some((item) => item.id === row.productId))
    .map((row) => order.items.some((item) => item.id === row.productId && (item.lineKey || item.id) === row.lineKey) ? row : { ...row, lineKey: undefined })
  const allocated = allocateReturnUnits(order.items, [...rows, ...earlierRows])
  if (!allocated.ok) return allocated
  const refundedBefore = earlier.reduce((sum, other) => sum + other.refundAmount, 0)
  return { ok: true, refundAmount: calculateReturnRefund({ order, returned: allocated.units, refundedBefore }) }
}
