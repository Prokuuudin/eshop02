import type { ServerOrder } from '@/lib/orders-data-types'
import { buildVariantKey } from '@/lib/product-variants'

/** The idempotency key was already used for an order of somebody else or for another purchase. */
export class CheckoutKeyReusedError extends Error {
  constructor() {
    super('Idempotency key was already used for another order')
    this.name = 'CheckoutKeyReusedError'
  }
}

type Line = { id: string; quantity: number; selectedVariants?: Parameters<typeof buildVariantKey>[0] }

function unitsByLine(lines: readonly Line[]): string {
  const units = new Map<string, number>()
  for (const { id, quantity, selectedVariants } of lines) {
    const line = JSON.stringify([id, buildVariantKey(selectedVariants) ?? ''])
    units.set(line, (units.get(line) ?? 0) + quantity)
  }
  return JSON.stringify([...units].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

/** Whether a repeated request asks for the purchase its key already made: goods, payment and delivery method. */
export function isSamePurchase(
  order: Pick<ServerOrder, 'items' | 'paymentMethod' | 'deliveryMethod'>,
  request: { items: readonly Line[]; paymentMethod: string; deliveryMethod: string },
): boolean {
  return order.paymentMethod === request.paymentMethod
    && order.deliveryMethod === request.deliveryMethod
    && unitsByLine(order.items) === unitsByLine(request.items)
}
