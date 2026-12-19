import { describe, expect, it } from 'vitest'
import { isSamePurchase } from './checkout-idempotency'
import type { ServerOrder } from './orders-data-types'

const size = (value: string) => [{ groupName: 'Size', value }]
const order = {
  paymentMethod: 'bank', deliveryMethod: 'pickup',
  items: [{ id: 'a', quantity: 2, selectedVariants: size('S') }, { id: 'b', quantity: 1 }],
} as ServerOrder
const request = { paymentMethod: 'bank', deliveryMethod: 'pickup', items: [{ id: 'b', quantity: 1 }, { id: 'a', quantity: 2, selectedVariants: size('S') }] }

describe('isSamePurchase', () => {
  it('accepts the same goods in any order and split over lines', () => {
    expect(isSamePurchase(order, request)).toBe(true)
    expect(isSamePurchase(order, { ...request, items: [{ id: 'a', quantity: 1, selectedVariants: size('S') }, ...request.items.slice(0, 1), { id: 'a', quantity: 1, selectedVariants: size('S') }] })).toBe(true)
  })

  it.each([
    ['quantity', { items: [{ id: 'b', quantity: 2 }, request.items[1]] }],
    ['variant', { items: [request.items[0], { id: 'a', quantity: 2, selectedVariants: size('L') }] }],
    ['missing line', { items: [request.items[1]] }],
    ['payment method', { paymentMethod: 'paysera' }],
    ['delivery method', { deliveryMethod: 'courier' }],
  ])('refuses another %s', (_name, patch) => {
    expect(isSamePurchase(order, { ...request, ...patch })).toBe(false)
  })
})
