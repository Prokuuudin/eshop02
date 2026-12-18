import { describe, expect, it } from 'vitest'
import { hasDiscountSplit, splitDiscount } from './discount-split'

const line = (price: number, quantity = 1, promotionDiscount?: number) => ({ price, quantity, promotionDiscount })

describe('splitDiscount', () => {
  it('gives the discount only to the lines that took part', () => {
    expect(splitDiscount(8.65, [line(12.35, 2), line(9.99)], [0])).toEqual([8.65, 0])
  })

  it('adds up to the discount to the cent, whatever the rounding', () => {
    expect(splitDiscount(0.1, [line(1), line(1), line(1)], [0, 1, 2])).toEqual([0.04, 0.03, 0.03])
    let seed = 3
    const next = (max: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % max) + 1
    for (let n = 0; n < 2000; n += 1) {
      const items = Array.from({ length: next(6) }, () => line(next(5000) / 100, next(5)))
      const eligible = items.flatMap((_, index) => (next(3) > 1 ? [index] : []))
      const cents = (index: number) => Math.round(items[index].price * 100) * items[index].quantity
      const gross = eligible.reduce((sum, index) => sum + cents(index), 0)
      if (gross === 0) continue
      const discount = next(gross) / 100
      const shares = splitDiscount(discount, items, eligible)!
      expect(shares.reduce((sum, share) => sum + Math.round(share * 100), 0)).toBe(Math.round(discount * 100))
      shares.forEach((share, index) => {
        expect(share).toBeGreaterThanOrEqual(0)
        expect(Math.round(share * 100)).toBeLessThanOrEqual(eligible.includes(index) ? cents(index) : 0)
      })
    }
  })

  it('has no answer when the lines cannot carry the discount', () => {
    expect(splitDiscount(5, [line(3), line(10)], [0])).toBeUndefined()
    expect(splitDiscount(5, [line(3)], [])).toBeUndefined()
  })
})

describe('hasDiscountSplit', () => {
  it('trusts only a split that adds up to the discount of the order', () => {
    expect(hasDiscountSplit({ discount: 0, items: [line(10)] })).toBe(true)
    expect(hasDiscountSplit({ discount: 3, items: [line(10, 1, 3), line(5)] })).toBe(true)
    expect(hasDiscountSplit({ discount: 3, items: [line(10), line(5)] })).toBe(false)
    expect(hasDiscountSplit({ discount: 3, items: [line(10, 1, 2), line(5)] })).toBe(false)
  })
})
