import { describe, expect, it } from 'vitest'
import { allocateReturnUnits, calculateReturnRefund, evaluateReturn, type RefundOrder } from './return-refund'

const rule = { campaignId: 'c1', giftMechanic: 'cheapest' as const, buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }
const order = (items: RefundOrder['items'], extra: Partial<RefundOrder> = {}): RefundOrder => {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  const discount = extra.discount ?? 0
  const delivery = extra.delivery ?? 0
  return { items, discount, delivery, total: subtotal - discount + delivery, ...extra }
}
/** 2+1 with prices 10/9/8: the customer paid 19, the unit for 8 was free. */
const gift = (extra: Partial<RefundOrder> = {}) => order([
  { id: 'a', price: 10, quantity: 1, promotionRules: [rule] },
  { id: 'b', price: 9, quantity: 1, promotionRules: [rule] },
  { id: 'c', price: 8, quantity: 1, promotionRules: [rule], promotionDiscount: 8, promotionDiscountedUnits: 1, promotionId: 'c1' },
], { discount: 8, ...extra })
const refund = (input: RefundOrder, returning: number[], before = input.items.map(() => 0), refundedBefore = 0) =>
  calculateReturnRefund({ order: input, returned: returning.map((units, index) => units + before[index]), refundedBefore })

describe('calculateReturnRefund', () => {
  it('pays price × quantity for an order without discounts', () => {
    expect(refund(order([{ id: 'a', price: 10.1, quantity: 3 }], { delivery: 5 }), [2])).toBe(20.2)
  })

  it('pays nothing for the free unit and only the lost entitlement for a paid one', () => {
    expect(refund(gift(), [0, 0, 1])).toBe(0)
    // Keeps 9 and 8 without the gift: 19 paid − 17 = 2.
    expect(refund(gift(), [1, 0, 0])).toBe(2)
    expect(refund(gift(), [1, 1, 0])).toBe(11)
  })

  it('pays a full return back exactly, without the delivery', () => {
    expect(refund(gift({ delivery: 5, total: 24 }), [1, 1, 1])).toBe(19)
  })

  it('keeps the gift of a group that stays complete', () => {
    const six = order([{ id: 'a', price: 10, quantity: 6, promotionRules: [rule], promotionDiscount: 20, promotionDiscountedUnits: 2 }], { discount: 20 })
    expect(refund(six, [3])).toBe(20)
    expect(refund(six, [1])).toBe(0)
    expect(refund(six, [2])).toBe(10)
  })

  it.each([[[0, 1, 2]], [[2, 1, 0]], [[1, 0, 2]]])('never exceeds the paid amount over repeated returns (%j)', (sequence) => {
    const input = gift()
    const before = [0, 0, 0]
    let refunded = 0
    for (const index of sequence) {
      const returning = [0, 0, 0].map((_, i) => (i === index ? 1 : 0))
      const amount = refund(input, returning, before, refunded)
      expect(amount).toBeGreaterThanOrEqual(0)
      refunded += amount
      before[index] = 1
    }
    expect(refunded).toBe(19)
  })

  it('checks the minimum order amount of the campaign again', () => {
    const small = { ...rule, minOrderAmount: 30 }
    const input = order([{ id: 'a', price: 10, quantity: 3, promotionRules: [small], promotionDiscount: 10, promotionDiscountedUnits: 1 }, { id: 'x', price: 5, quantity: 1 }], { discount: 10 })
    expect(refund(input, [0, 1])).toBe(5)
    const strict = order([{ ...input.items[0], promotionRules: [{ ...rule, minOrderAmount: 35 }] }, input.items[1]], { discount: 10 })
    expect(refund(strict, [0, 1])).toBe(0)
  })

  it('spreads a promo code or percent discount over the goods', () => {
    const input = order([{ id: 'a', price: 10, quantity: 1 }, { id: 'b', price: 20, quantity: 1 }], { discount: 3 })
    expect(refund(input, [1, 0])).toBe(9)
    expect(refund(input, [0, 1], [1, 0], 9)).toBe(18)
  })

  it('uses the stored line split of a second-item order', () => {
    const input = order([{ id: 'a', price: 10, quantity: 1 }, { id: 'b', price: 8, quantity: 1, promotionDiscount: 4, promotionDiscountedUnits: 1, promotionId: 's' }], { discount: 4 })
    expect(refund(input, [0, 1])).toBe(4)
    expect(refund(input, [1, 0])).toBe(10)
  })

  it('refunds only the money part when bonus points paid the rest', () => {
    const input = order([{ id: 'a', price: 10, quantity: 2 }], { total: 15, delivery: 0 })
    expect(refund(input, [1])).toBe(7.5)
    expect(refund(input, [1], [1], 7.5)).toBe(7.5)
  })

  it('leaves VAT added on top by old orders out, as before', () => {
    expect(refund(order([{ id: 'a', price: 10, quantity: 1 }], { total: 12.1 }), [1])).toBe(10)
  })

  it('never goes negative after an older, too generous refund, and is zero for a fully refunded order', () => {
    expect(refund(gift(), [0, 1, 0], [1, 0, 0], 18)).toBe(0)
    expect(refund(gift({ paymentStatus: 'refunded' }), [1, 1, 1])).toBe(0)
  })
})

describe('allocateReturnUnits', () => {
  const items = [{ id: 'p', price: 1, quantity: 2, lineKey: 'p::red' }, { id: 'p', price: 2, quantity: 1, lineKey: 'p::blue' }, { id: 'q', price: 3, quantity: 1 }]

  it('finds the line of a variant by its key and falls back to the product', () => {
    expect(allocateReturnUnits(items, [{ productId: 'p', lineKey: 'p::blue', quantity: 1 }])).toEqual({ ok: true, units: [0, 1, 0] })
    expect(allocateReturnUnits(items, [{ productId: 'p', quantity: 3 }, { productId: 'q', lineKey: 'q', quantity: 1 }])).toEqual({ ok: true, units: [2, 1, 1] })
  })

  it('places keyed rows first, so an old row without a key takes what is left', () => {
    expect(allocateReturnUnits(items, [{ productId: 'p', quantity: 1 }, { productId: 'p', lineKey: 'p::red', quantity: 2 }])).toEqual({ ok: true, units: [2, 1, 0] })
  })

  it('reports unknown lines and too many units', () => {
    expect(allocateReturnUnits(items, [{ productId: 'z', quantity: 1 }])).toEqual({ ok: false, error: 'item_not_in_order', productId: 'z' })
    expect(allocateReturnUnits(items, [{ productId: 'p', lineKey: 'p::green', quantity: 1 }])).toEqual({ ok: false, error: 'item_not_in_order', productId: 'p' })
    expect(allocateReturnUnits(items, [{ productId: 'p', lineKey: 'p::blue', quantity: 2 }])).toEqual({ ok: false, error: 'quantity_exceeds_order', productId: 'p' })
  })
})

describe('evaluateReturn', () => {
  it('counts the units and the money of the other returns of the order', () => {
    const first = evaluateReturn(gift(), [{ productId: 'a', quantity: 1 }], [])
    expect(first).toEqual({ ok: true, refundAmount: 2 })
    expect(evaluateReturn(gift(), [{ productId: 'b', quantity: 1 }, { productId: 'c', quantity: 1 }], [{ items: [{ productId: 'a', quantity: 1 }], refundAmount: 2 }])).toEqual({ ok: true, refundAmount: 17 })
    expect(evaluateReturn(gift(), [{ productId: 'a', quantity: 1 }], [{ items: [{ productId: 'a', quantity: 1 }], refundAmount: 2 }])).toEqual({ ok: false, error: 'quantity_exceeds_order', productId: 'a' })
  })

  it('ignores earlier rows of products that are no longer in the order', () => {
    expect(evaluateReturn(gift(), [{ productId: 'c', quantity: 1 }], [{ items: [{ productId: 'gone', quantity: 1 }, { broken: true }], refundAmount: 0 }])).toEqual({ ok: true, refundAmount: 0 })
  })
})
