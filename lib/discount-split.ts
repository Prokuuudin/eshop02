import { toCents } from '@/lib/second-item-discount'

type PricedLine = { price: number; quantity: number }

const grossCents = (line: PricedLine): number => toCents(line.price) * line.quantity

/**
 * Shares of an order discount per line, in euros. Only the lines in `participants` carry it, in
 * proportion to their value; the leftover cents go to the largest remainders, so the shares
 * always add up to the discount. Undefined when those lines cannot carry the whole discount.
 */
export function splitDiscount(discount: number, lines: readonly PricedLine[], participants: readonly number[]): number[] | undefined {
  const total = toCents(discount)
  const gross = lines.map((line, index) => participants.includes(index) ? grossCents(line) : 0)
  const sum = gross.reduce((acc, value) => acc + value, 0)
  if (total < 0 || total > sum) return undefined
  if (total === 0) return lines.map(() => 0)
  const shares = gross.map((value) => Math.floor(total * value / sum))
  const byRemainder = gross.map((value, index) => ({ index, remainder: (total * value) % sum }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  let left = total - shares.reduce((acc, value) => acc + value, 0)
  for (const { index } of byRemainder) {
    if (left <= 0) break
    shares[index] += 1
    left -= 1
  }
  return shares.map((cents) => cents / 100)
}

/**
 * Whether the stored shares explain the whole discount of an order. Orders placed before every
 * discount was split by line do not have them, and what took part then cannot be known any more.
 */
export function hasDiscountSplit(order: { discount: number; items: ReadonlyArray<{ promotionDiscount?: number }> }): boolean {
  return order.items.reduce((sum, item) => sum + toCents(item.promotionDiscount ?? 0), 0) === toCents(order.discount)
}
