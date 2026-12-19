import { buyXGetYGroupKey, type BuyXGetYRule } from '@/lib/buy-x-get-y'
import { allocatePromotions, type PromotionTerm } from '@/lib/promotion-allocation'
import { buildVariantKey } from '@/lib/product-variants'
import { hasDiscountSplit } from '@/lib/discount-split'
import { toCents } from '@/lib/second-item-discount'

/**
 * Money side of a return. The amount is the difference between what the customer paid for the
 * goods and what the goods they keep would have cost under the conditions of the same order, so
 * a free unit brings no money and all returns of an order together never exceed the payment.
 * It depends only on the order itself, never on current prices or campaigns.
 * Pure, integer cents inside.
 */

/** Statuses in which the amount of a return is decided, so it counts as refunded for the other returns. */
export const DECIDED_STATUSES = ['approved', 'refunded', 'completed']

/** Where a return can go. Money that has been returned cannot be undone here, so those two only close. */
export const RETURN_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['approved', 'rejected', 'refunded', 'completed'],
  rejected: ['pending', 'approved', 'refunded', 'completed'],
  approved: ['pending', 'rejected', 'refunded', 'completed'],
  refunded: ['completed'],
  completed: [],
}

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
  promotionTerms?: PromotionTerm[]
  promotions?: Array<{ campaignId: string; units: number; discount: number }>
}

export type RefundOrder = {
  items: RefundOrderItem[]
  discount: number
  delivery: number
  total: number
  paymentStatus: string
}

export type ReturnRow = { productId: string; quantity: number; lineKey?: string }

/** Another return of the order. While it is `open` its units count, but no money has been promised. */
export type EarlierReturn = { items: unknown; refundAmount: number; open?: boolean }

/** Why no money may be refunded; the goods can still be taken back. */
export type RefundBlock = 'order_not_paid' | 'order_refunded' | 'over_refunded' | 'order_not_found'

export type RefundEvaluation = {
  refundAmount: number
  /** The order does not explain what was paid for which goods: the amount is an estimate. */
  preliminary: boolean
  preliminaryReason?: PreliminaryReason
  /** Money received for the goods, without the delivery. */
  paid: number
  refundedBefore: number
  remaining: number
  blocked?: RefundBlock
  /** The amount already decided for this return still holds. */
  settled: boolean
}

const isGiftOrder = (order: RefundOrder): boolean => order.items.some((item) => item.promotionRules?.length)

/**
 * Why a refund can only be estimated and staff have to confirm it:
 * - `paid_above_goods`: the order cost more than its goods, e.g. old orders with VAT on top of the
 *   stored prices. What the difference was for is not stored, so it is never guessed;
 * - `discount_unknown`: the lines the discount belonged to are not known.
 */
export type PreliminaryReason = 'paid_above_goods' | 'discount_unknown'

export function preliminaryRefundReason(order: RefundOrder): PreliminaryReason | undefined {
  // One cent of rounding does not make an order a special one.
  if (toCents(order.total) - toCents(order.delivery) > goodsCents(order) + 1) return 'paid_above_goods'
  return !isGiftOrder(order) && !hasDiscountSplit(order) ? 'discount_unknown' : undefined
}

/** All goods of the order at their stored prices minus its discount. */
function goodsCents(order: RefundOrder): number {
  const gross = order.items.reduce((sum, item) => sum + toCents(item.price) * item.quantity, 0)
  return gross - Math.min(toCents(order.discount), gross)
}

/**
 * Lines whose discount depends on which units are kept: those a gift campaign covers and those
 * that can form pairs with them. The other lines keep their own share, as in an order without gifts.
 */
function recalculatedLines(items: readonly RefundOrderItem[]): Set<number> {
  const result = new Set(items.flatMap((item, index) => (item.promotionRules?.length ? [index] : [])))
  const pairs = (item: RefundOrderItem) => (item.promotionTerms ?? []).filter((term) => term.type === 'second_item').map((term) => term.campaignId)
  for (let size = -1; size !== result.size;) {
    size = result.size
    const linked = new Set([...result].flatMap((index) => pairs(items[index])))
    items.forEach((item, index) => { if (pairs(item).some((id) => linked.has(id))) result.add(index) })
  }
  return result
}

/** Goods at their prices minus the discount the kept units are entitled to. */
function keptValueCents(order: RefundOrder, kept: readonly number[]): number {
  const { items } = order
  const gross = items.reduce((sum, item, index) => sum + toCents(item.price) * kept[index], 0)
  const orderDiscount = toCents(order.discount)
  const shareOf = (item: RefundOrderItem, index: number) =>
    item.quantity > 0 ? Math.round(toCents(item.promotionDiscount ?? 0) * kept[index] / item.quantity) : 0
  let discount: number
  const recalculated = isGiftOrder(order) ? recalculatedLines(items) : new Set<number>()
  // While nothing of those lines comes back and every gift is still earned, their discount is the one the customer paid with.
  const unchanged = [...recalculated].every((index) => kept[index] === items[index].quantity
    && (items[index].promotionRules ?? []).every((rule) => gross >= toCents(rule.minOrderAmount)))
  if (hasDiscountSplit(order) && unchanged) {
    discount = items.reduce((sum, item, index) => sum + shareOf(item, index), 0)
  } else if (isGiftOrder(order)) {
    discount = allocatePromotions(items.flatMap((item, index) => recalculated.has(index) ? [{
      index, key: buyXGetYGroupKey(item.id, buildVariantKey(item.selectedVariants)), quantity: kept[index], price: item.price,
      // Only a gift is lost below its minimum order amount; other discounts stay with the goods, with or without a gift in the order.
      rules: [...item.promotionRules ?? [], ...(item.promotionTerms ?? []).map((term) => ({ ...term, minOrderAmount: 0 }))],
    }] : []), gross).discountCents + items.reduce((sum, item, index) => sum + (recalculated.has(index) ? 0 : shareOf(item, index)), 0)
  } else {
    // Only an estimate: spread over all goods, because the lines that took part are not known.
    const full = items.reduce((sum, item) => sum + toCents(item.price) * item.quantity, 0)
    discount = full > 0 ? Math.round(orderDiscount * gross / full) : 0
  }
  return gross - Math.min(discount, orderDiscount, gross)
}

/**
 * Finds the order lines of returned units, one list of units per row. Rows with a line key are
 * placed first; rows saved before line keys were stored take the remaining units of their product.
 */
export function allocateReturnUnits(
  items: ReadonlyArray<Pick<RefundOrderItem, 'id' | 'quantity' | 'lineKey'>>,
  rows: readonly ReturnRow[],
): { ok: true; units: number[][] } | { ok: false; error: 'item_not_in_order' | 'quantity_exceeds_order'; productId: string } {
  const free = items.map((item) => item.quantity)
  const units = rows.map(() => items.map(() => 0))
  const order = rows.map((row, rowIndex) => ({ row, rowIndex })).sort((a, b) => Number(!a.row.lineKey) - Number(!b.row.lineKey))
  for (const { row, rowIndex } of order) {
    const lines = items.flatMap((item, index) => item.id === row.productId && (!row.lineKey || (item.lineKey || item.id) === row.lineKey) ? [index] : [])
    if (lines.length === 0) return { ok: false, error: 'item_not_in_order', productId: row.productId }
    let left = row.quantity
    for (const index of lines) {
      const taken = Math.min(left, free[index])
      units[rowIndex][index] += taken
      free[index] -= taken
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

/**
 * Checks the rows of a return against the other returns of the order and calculates its refund.
 * Spent bonus points lower the amount: only the part paid in money is refunded. `current` is the
 * amount already decided for this return, if any.
 */
export function evaluateReturn(
  order: RefundOrder,
  rows: readonly ReturnRow[],
  earlier: readonly EarlierReturn[],
  current?: { refundAmount: number; confirmed: boolean },
): ({ ok: true } & RefundEvaluation) | Extract<ReturnType<typeof allocateReturnUnits>, { ok: false }> {
  const { items } = order
  const earlierRows = earlier.flatMap((other) => (Array.isArray(other.items) ? other.items as unknown[] : []).filter(isReturnRow))
    // The lines of an unpaid order may have been edited since.
    .filter((row) => items.some((item) => item.id === row.productId))
    .map((row) => items.some((item) => item.id === row.productId && (item.lineKey || item.id) === row.lineKey) ? row : { ...row, lineKey: undefined })
  const allocated = allocateReturnUnits(items, [...rows, ...earlierRows])
  if (!allocated.ok) return allocated

  const goods = goodsCents(order)
  const received = order.paymentStatus === 'paid' ? Math.max(0, toCents(order.total) - toCents(order.delivery)) : 0
  const paid = Math.min(goods, received)
  /** What is due back once the units of these rows have been returned. */
  const due = (returned: readonly number[][]) => goods <= 0 || paid <= 0 ? 0 : Math.round(Math.max(0, goods - keptValueCents(order, items.map((item, index) =>
    Math.max(0, item.quantity - returned.reduce((sum, units) => sum + units[index], 0))))) * paid / goods)
  const dueAll = due(allocated.units)
  const dueEarlier = due(allocated.units.slice(rows.length))

  const decided = earlier.filter((other) => !other.open)
  const refunded = decided.reduce((sum, other) => sum + toCents(other.refundAmount), 0)
  const gifts = isGiftOrder(order)
  const preliminaryReason = preliminaryRefundReason(order)
  const preliminary = !!preliminaryReason
  // A cent per return: what a unit brings depends on the rounding of the returns before it.
  const tolerance = decided.length
  const remaining = Math.max(0, received - refunded)

  // With a split every return has its own exact value, so a refund above it is an overpayment.
  // Losing a gift depends on the order of the returns, there only the payment is a limit.
  const overRefunded = preliminary ? refunded > received : gifts ? refunded > paid : refunded > dueEarlier + tolerance
  const blocked: RefundBlock | undefined = order.paymentStatus === 'refunded' ? 'order_refunded'
    : order.paymentStatus !== 'paid' ? 'order_not_paid'
      : overRefunded ? 'over_refunded' : undefined

  let amount: number
  if (blocked) amount = 0
  else if (preliminary) amount = Math.min(dueAll - dueEarlier, remaining)
  else if (gifts) amount = dueAll - (earlier.some((other) => other.open) ? Math.max(refunded, dueEarlier) : refunded)
  else amount = dueAll - (Math.abs(dueEarlier - refunded) <= tolerance ? refunded : dueEarlier)

  const stored = current ? refunded + toCents(current.refundAmount) : 0
  const settled = !!current && !blocked
    && (preliminary ? current.confirmed && stored <= received : gifts ? stored <= paid : stored <= dueAll + tolerance && stored <= paid)
  return {
    ok: true,
    refundAmount: Math.max(0, Math.min(amount, remaining)) / 100,
    preliminary,
    ...(preliminaryReason ? { preliminaryReason } : {}),
    paid: received / 100,
    refundedBefore: refunded / 100,
    remaining: remaining / 100,
    ...(blocked ? { blocked } : {}),
    settled,
  }
}

export type ReturnRefund = ReturnType<typeof evaluateReturn>
