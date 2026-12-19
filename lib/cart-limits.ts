/**
 * Largest cart the server prices. Far above a real B2B order, but it bounds the work of the
 * endpoints that accept a list of products; the checkout itself allows less.
 */
export const MAX_PRICED_LINES = 500
export const MAX_LINE_QUANTITY = 10_000

export function isPriceableCart(items: ReadonlyArray<{ quantity?: unknown } | null>): boolean {
  return items.length <= MAX_PRICED_LINES && items.every((item) => !!item && !(Number(item.quantity) > MAX_LINE_QUANTITY))
}
