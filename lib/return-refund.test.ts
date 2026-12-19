import { describe, expect, it } from 'vitest'
import { allocateReturnUnits, evaluateReturn, type EarlierReturn, type RefundOrder } from './return-refund'

const rule = { campaignId: 'c1', giftMechanic: 'cheapest' as const, buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }
const order = (items: RefundOrder['items'], extra: Partial<RefundOrder> = {}): RefundOrder => {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  const discount = extra.discount ?? 0
  const delivery = extra.delivery ?? 0
  return { items, discount, delivery, total: subtotal - discount + delivery, paymentStatus: 'paid', ...extra }
}
/** 2+1 with prices 10/9/8: the customer paid 19, the unit for 8 was free. */
const gift = (extra: Partial<RefundOrder> = {}) => order([
  { id: 'a', price: 10, quantity: 1, promotionRules: [rule] },
  { id: 'b', price: 9, quantity: 1, promotionRules: [rule] },
  { id: 'c', price: 8, quantity: 1, promotionRules: [rule], promotionDiscount: 8, promotionDiscountedUnits: 1, promotionId: 'c1' },
], { discount: 8, ...extra })
const rowsOf = (input: RefundOrder, units: number[]) => units.flatMap((quantity, index) => quantity > 0 ? [{ productId: input.items[index].id, quantity }] : [])
const evaluate = (input: RefundOrder, returning: number[], earlier: EarlierReturn[] = [], current?: { refundAmount: number; confirmed: boolean }) => {
  const result = evaluateReturn(input, rowsOf(input, returning), earlier, current)
  if (!result.ok) throw new Error(result.error)
  return result
}
const before = (input: RefundOrder, units: number[], refundAmount: number): EarlierReturn => ({ items: rowsOf(input, units), refundAmount })
const refund = (input: RefundOrder, returning: number[], earlier: EarlierReturn[] = []) => evaluate(input, returning, earlier).refundAmount

describe('refund amount', () => {
  it('pays price × quantity for an order without discounts', () => {
    expect(evaluate(order([{ id: 'a', price: 10.1, quantity: 3 }], { delivery: 5 }), [2]))
      .toMatchObject({ refundAmount: 20.2, preliminary: false, paid: 30.3, refundedBefore: 0, remaining: 30.3 })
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
    const earlier: EarlierReturn[] = []
    for (const index of sequence) {
      const units = [0, 0, 0].map((_, i) => (i === index ? 1 : 0))
      const amount = refund(input, units, earlier)
      expect(amount).toBeGreaterThanOrEqual(0)
      earlier.push(before(input, units, amount))
    }
    expect(earlier.reduce((sum, { refundAmount }) => sum + refundAmount, 0)).toBe(19)
  })

  it('checks the minimum order amount of the campaign again', () => {
    const small = { ...rule, minOrderAmount: 30 }
    const input = order([{ id: 'a', price: 10, quantity: 3, promotionRules: [small], promotionDiscount: 10, promotionDiscountedUnits: 1 }, { id: 'x', price: 5, quantity: 1 }], { discount: 10 })
    expect(refund(input, [0, 1])).toBe(5)
    const strict = order([{ ...input.items[0], promotionRules: [{ ...rule, minOrderAmount: 35 }] }, input.items[1]], { discount: 10 })
    expect(refund(strict, [0, 1])).toBe(0)
  })

  it('keeps the stored discount of a gift campaign while none of its units come back', () => {
    // 3 × 10 with one free unit; the other product had 10% of its own.
    const input = order([
      { id: 'a', price: 10, quantity: 3, promotionRules: [rule], promotionDiscount: 10, promotionDiscountedUnits: 1 },
      { id: 'x', price: 5, quantity: 2, promotionDiscount: 1 },
    ], { discount: 11 })
    expect(refund(input, [0, 1])).toBe(4.5)
    expect(refund(input, [0, 1], [before(input, [0, 1], 4.5)])).toBe(4.5)
  })

  it('charges a discount only to the lines that had it', () => {
    // −35% on two units of one brand: 24.70 − 8.65; the other product was paid in full.
    const input = order([{ id: 'a', price: 12.35, quantity: 2, promotionDiscount: 8.65 }, { id: 'b', price: 9.99, quantity: 1 }], { discount: 8.65 })
    expect(evaluate(input, [0, 1])).toMatchObject({ refundAmount: 9.99, preliminary: false })
    expect(refund(input, [1, 0])).toBe(8.03)
    expect(refund(input, [1, 0], [before(input, [1, 0], 8.03)])).toBe(8.02)
  })

  it('uses the stored line split of a second-item order', () => {
    const input = order([{ id: 'a', price: 10, quantity: 1 }, { id: 'b', price: 8, quantity: 1, promotionDiscount: 4, promotionDiscountedUnits: 1, promotionId: 's' }], { discount: 4 })
    expect(refund(input, [0, 1])).toBe(4)
    expect(refund(input, [1, 0])).toBe(10)
  })

  it('refunds only the money part when bonus points paid the rest', () => {
    const input = order([{ id: 'a', price: 10, quantity: 2 }], { total: 15 })
    expect(refund(input, [1])).toBe(7.5)
    expect(refund(input, [1], [before(input, [1], 7.5)])).toBe(7.5)
  })

})

describe('an order that cost more than its goods', () => {
  // Old shop: VAT was added on top of the stored prices, so the goods alone do not explain the payment.
  const input = order([{ id: 'a', price: 60, quantity: 1 }, { id: 'b', price: 40, quantity: 1 }], { delivery: 5, total: 126 })

  it('gets an estimate from the goods and leaves the rest of the payment to staff', () => {
    expect(evaluate(input, [1, 1])).toMatchObject({ refundAmount: 100, preliminary: true, preliminaryReason: 'paid_above_goods', paid: 121, remaining: 121 })
    expect(evaluate(input, [1, 0])).toMatchObject({ refundAmount: 60, preliminary: true, remaining: 121 })
  })

  it('holds a confirmed amount up to the payment and nothing above it', () => {
    expect(evaluate(input, [1, 1], [], { refundAmount: 121, confirmed: true }).settled).toBe(true)
    expect(evaluate(input, [1, 1], [], { refundAmount: 121.01, confirmed: true }).settled).toBe(false)
    expect(evaluate(input, [1, 1], [], { refundAmount: 100, confirmed: false }).settled).toBe(false)
  })

  it('counts earlier refunds against the payment', () => {
    expect(evaluate(input, [0, 1], [before(input, [1, 0], 72.6)])).toMatchObject({ refundAmount: 40, refundedBefore: 72.6, remaining: 48.4 })
    expect(evaluate(input, [0, 1], [before(input, [1, 0], 100)])).toMatchObject({ refundAmount: 21, remaining: 21 })
    expect(evaluate(input, [0, 1], [before(input, [1, 0], 121.01)])).toMatchObject({ refundAmount: 0, blocked: 'over_refunded' })
  })

  it('needs the confirmation also with a stored discount split', () => {
    const split = order([{ id: 'a', price: 60, quantity: 1, promotionDiscount: 10 }, { id: 'b', price: 40, quantity: 1 }], { discount: 10, total: 108.9 })
    expect(evaluate(split, [1, 0])).toMatchObject({ refundAmount: 50, preliminary: true, preliminaryReason: 'paid_above_goods' })
  })

  it.each([
    ['without a discount', order([{ id: 'a', price: 12.35, quantity: 2 }], { delivery: 4.99 })],
    ['with a campaign or promo code', order([{ id: 'a', price: 12.35, quantity: 2, promotionDiscount: 8.65 }, { id: 'b', price: 9.99, quantity: 1 }], { discount: 8.65, delivery: 5 })],
    ['with a free gift', gift({ delivery: 5, total: 24 })],
    ['with bonus points', order([{ id: 'a', price: 10, quantity: 2 }], { total: 15 })],
    ['a cent off by rounding', order([{ id: 'a', price: 3.33, quantity: 3 }], { total: 10 })],
  ])('leaves an order of today alone: %s', (_name, input) => {
    const result = evaluate(input, input.items.map((_, index) => index === 0 ? 1 : 0))
    expect(result.preliminary).toBe(false)
    expect(result.preliminaryReason).toBeUndefined()
  })
})

describe('an order with several campaigns', () => {
  const percent = (campaignId: string, value: number, minOrderAmount = 0) => ({ type: 'percent' as const, campaignId, percent: value, minOrderAmount })
  const pair = { type: 'second_item' as const, campaignId: 's', percent: 50, maxPairs: null, minOrderAmount: 0 }

  it('returns independent percentages line by line', () => {
    const input = order([
      { id: 'a', price: 100, quantity: 1, promotionDiscount: 25, promotions: [{ campaignId: 'p', units: 1, discount: 25 }], promotionTerms: [percent('p', 25, 150)] },
      { id: 'b', price: 100, quantity: 1, promotionDiscount: 35, promotions: [{ campaignId: 'q', units: 1, discount: 35 }], promotionTerms: [percent('q', 35)] },
    ], { discount: 60 })
    expect(evaluate(input, [0, 1])).toMatchObject({ refundAmount: 65, preliminary: false })
    expect(refund(input, [1, 0])).toBe(75)
    expect(refund(input, [1, 1])).toBe(140)
  })

  /** Four units for 10 with 2+1 and −20%: three in the group, one at 8. Paid 28. */
  const mixed = () => order([{
    id: 'a', price: 10, quantity: 4, promotionDiscount: 12, promotionRules: [rule], promotionTerms: [percent('p', 20)],
    promotions: [{ campaignId: 'c1', units: 1, discount: 10 }, { campaignId: 'p', units: 1, discount: 2 }],
  }], { discount: 12 })

  it('prices the units that are kept with all conditions of the order', () => {
    expect(refund(mixed(), [1])).toBe(8) // keeps the group: 20
    expect(refund(mixed(), [2])).toBe(12) // two units at 8 instead of a broken group at 10
    expect(refund(mixed(), [3])).toBe(20)
    expect(refund(mixed(), [4])).toBe(28)
  })

  it('never pays back more than was paid, unit by unit', () => {
    const input = mixed()
    const earlier: EarlierReturn[] = []
    for (let i = 0; i < 4; i += 1) earlier.push(before(input, [1], refund(input, [1], earlier)))
    expect(earlier.map((entry) => entry.refundAmount)).toEqual([8, 4, 8, 8])
  })

  it('leaves the discounts of other products alone when a gift is recalculated', () => {
    const input = order([
      { id: 'a', price: 10, quantity: 3, promotionDiscount: 10, promotionRules: [rule], promotions: [{ campaignId: 'c1', units: 1, discount: 10 }] },
      { id: 'b', price: 10, quantity: 1, promotionTerms: [pair] },
      { id: 'c', price: 8, quantity: 1, promotionDiscount: 4, promotions: [{ campaignId: 's', units: 1, discount: 4 }], promotionTerms: [pair] },
      { id: 'd', price: 50, quantity: 1, promotionDiscount: 5, promotions: [{ campaignId: 'p', units: 1, discount: 5 }], promotionTerms: [percent('p', 10, 60)] },
    ], { discount: 19 })
    // As in an order without a gift: the pair and the percentage stay with the goods that had them.
    expect(refund(input, [0, 1, 0, 0])).toBe(10)
    expect(refund(input, [0, 0, 0, 1])).toBe(45)
    expect(refund(input, [1, 0, 0, 0])).toBe(0)
    expect(refund(input, [3, 1, 1, 1])).toBe(79)
  })

  it('recalculates a pair that shares its campaign with a gift line', () => {
    // a a [b] as 2+1 and the pair (a, c): both campaigns cover a.
    const input = order([
      { id: 'a', price: 10, quantity: 3, promotionRules: [rule], promotionTerms: [pair] },
      { id: 'b', price: 9, quantity: 1, promotionRules: [rule], promotionDiscount: 9, promotions: [{ campaignId: 'c1', units: 1, discount: 9 }] },
      { id: 'c', price: 8, quantity: 1, promotionTerms: [pair], promotionDiscount: 4, promotions: [{ campaignId: 's', units: 1, discount: 4 }] },
    ], { discount: 13 })
    expect(refund(input, [0, 0, 1])).toBe(5) // keeps a a [a] and b
    expect(refund(input, [1, 0, 0])).toBe(6) // keeps a a [b] and c at its full price
    expect(refund(input, [3, 1, 1])).toBe(34)
  })
})

describe('an order without a reliable discount split', () => {
  const input = order([{ id: 'a', price: 10, quantity: 1 }, { id: 'b', price: 20, quantity: 1 }], { discount: 3 })

  it('gets an estimate that is marked as preliminary', () => {
    expect(evaluate(input, [1, 0])).toMatchObject({ refundAmount: 9, preliminary: true, preliminaryReason: 'discount_unknown', paid: 27, remaining: 27 })
  })

  it('offers no more than what is left after earlier, corrected refunds', () => {
    expect(evaluate(input, [0, 1], [before(input, [1, 0], 10)])).toMatchObject({ refundAmount: 17, refundedBefore: 10, remaining: 17 })
    expect(evaluate(input, [0, 1], [before(input, [1, 0], 5)])).toMatchObject({ refundAmount: 18, remaining: 22 })
  })

  it('is blocked when more than the payment has already been refunded', () => {
    expect(evaluate(input, [0, 1], [before(input, [1, 0], 27.01)])).toMatchObject({ refundAmount: 0, remaining: 0, blocked: 'over_refunded' })
  })
})

describe('payment state', () => {
  const input = order([{ id: 'a', price: 12.35, quantity: 2 }])

  it.each(['unpaid', 'pending', 'failed'])('allows no money for an order that is %s', (paymentStatus) => {
    expect(evaluate({ ...input, paymentStatus }, [1])).toMatchObject({ refundAmount: 0, paid: 0, remaining: 0, blocked: 'order_not_paid' })
  })

  it('allows no money once the whole order is refunded', () => {
    expect(evaluate({ ...input, paymentStatus: 'refunded' }, [1])).toMatchObject({ refundAmount: 0, remaining: 0, blocked: 'order_refunded' })
  })
})

describe('earlier refunds', () => {
  const input = order([{ id: 'a', price: 12.35, quantity: 2, promotionDiscount: 8.65 }, { id: 'b', price: 9.99, quantity: 1 }], { discount: 8.65 })

  it('block a new refund instead of being deducted when they were too generous', () => {
    expect(evaluate(input, [0, 1], [before(input, [1, 0], 12.35)])).toMatchObject({ refundAmount: 0, blocked: 'over_refunded' })
  })

  it('are not topped up when goods were taken back without money', () => {
    expect(refund(input, [0, 1], [before(input, [1, 0], 0)])).toBe(9.99)
  })

  it('do not block over a rounding cent', () => {
    // The second unit brought 8.02; alone it would be 8.03.
    expect(refund(input, [1, 0], [before(input, [1, 0], 8.02)])).toBe(8.03)
  })

  it('count the units of open requests, but not their money', () => {
    expect(refund(gift(), [0, 1, 1], [{ ...before(gift(), [1, 0, 0], 2), open: true }])).toBe(17)
    expect(evaluate(input, [1, 0], [{ ...before(input, [1, 0], 12.35), open: true }])).toMatchObject({ refundAmount: 8.02, refundedBefore: 0 })
    expect(evaluate(input, [1, 0], [{ ...before(input, [1, 0], 12.35), open: true }]).blocked).toBeUndefined()
  })
})

describe('an amount that is already decided', () => {
  const split = order([{ id: 'a', price: 12.35, quantity: 2, promotionDiscount: 8.65 }], { discount: 8.65 })
  const old = order([{ id: 'a', price: 10, quantity: 2 }], { discount: 4 })

  it('stays while it fits the payment, and a preliminary one only when staff confirmed it', () => {
    expect(evaluate(split, [1], [], { refundAmount: 8.03, confirmed: false }).settled).toBe(true)
    expect(evaluate(split, [1], [], { refundAmount: 12.35, confirmed: false }).settled).toBe(false)
    expect(evaluate(old, [1], [], { refundAmount: 9, confirmed: false }).settled).toBe(false)
    expect(evaluate(old, [1], [], { refundAmount: 9, confirmed: true }).settled).toBe(true)
    expect(evaluate(old, [1], [before(old, [1], 8)], { refundAmount: 9, confirmed: true }).settled).toBe(false)
    expect(evaluate({ ...split, paymentStatus: 'refunded' }, [1], [], { refundAmount: 8.03, confirmed: false }).settled).toBe(false)
  })
})

describe('allocateReturnUnits', () => {
  const items = [{ id: 'p', price: 1, quantity: 2, lineKey: 'p::red' }, { id: 'p', price: 2, quantity: 1, lineKey: 'p::blue' }, { id: 'q', price: 3, quantity: 1 }]

  it('finds the line of a variant by its key and falls back to the product', () => {
    expect(allocateReturnUnits(items, [{ productId: 'p', lineKey: 'p::blue', quantity: 1 }])).toEqual({ ok: true, units: [[0, 1, 0]] })
    expect(allocateReturnUnits(items, [{ productId: 'p', quantity: 3 }, { productId: 'q', lineKey: 'q', quantity: 1 }])).toEqual({ ok: true, units: [[2, 1, 0], [0, 0, 1]] })
  })

  it('places keyed rows first, so an old row without a key takes what is left', () => {
    expect(allocateReturnUnits(items, [{ productId: 'p', quantity: 1 }, { productId: 'p', lineKey: 'p::red', quantity: 2 }])).toEqual({ ok: true, units: [[0, 1, 0], [2, 0, 0]] })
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
    expect(first).toMatchObject({ ok: true, refundAmount: 2 })
    expect(evaluateReturn(gift(), [{ productId: 'b', quantity: 1 }, { productId: 'c', quantity: 1 }], [{ items: [{ productId: 'a', quantity: 1 }], refundAmount: 2 }])).toMatchObject({ ok: true, refundAmount: 17 })
    expect(evaluateReturn(gift(), [{ productId: 'a', quantity: 1 }], [{ items: [{ productId: 'a', quantity: 1 }], refundAmount: 2 }])).toEqual({ ok: false, error: 'quantity_exceeds_order', productId: 'a' })
  })

  it('ignores earlier rows of products that are no longer in the order', () => {
    expect(evaluateReturn(gift(), [{ productId: 'c', quantity: 1 }], [{ items: [{ productId: 'gone', quantity: 1 }, { broken: true }], refundAmount: 0 }])).toMatchObject({ ok: true, refundAmount: 0 })
  })
})
