import { describe, expect, it } from 'vitest'
import { pointsToEuros } from './bonus-program'
import { extractVat, orderVat } from './tax'
import { toCents } from './second-item-discount'

const order = (amounts: { subtotal: number; discount?: number; delivery?: number; bonusSpent?: number; tax?: number; total?: number }) => {
  const { subtotal, discount = 0, delivery = 0, bonusSpent = 0 } = amounts
  return {
    paymentProvider: 'manual' as string | undefined, paymentMethod: 'bank', discount, delivery, bonusSpent,
    tax: extractVat(subtotal - discount),
    total: Math.round((subtotal - discount + delivery - pointsToEuros(bonusSpent)) * 100) / 100,
    ...amounts,
  }
}
/** An order of the old shop: goods and delivery without VAT, VAT added to them. */
const imported = (amounts: Parameters<typeof order>[0]) => ({ ...order(amounts), paymentProvider: undefined, paymentMethod: 'Payments.CheckMoneyOrder' })

describe('orderVat', () => {
  it.each([
    ['goods only', { subtotal: 121 }, 21, 100],
    ['discount', { subtotal: 121, discount: 60.5 }, 10.5, 50],
    ['discount, delivery and points', { subtotal: 121, discount: 60.5, delivery: 10, bonusSpent: 500 }, 10.5, 50],
    ['free goods', { subtotal: 20, discount: 20, delivery: 5 }, 0, 0],
  ])('takes VAT out of the paid goods: %s', (_, amounts, vat, goodsWithoutVat) => {
    expect(orderVat(order(amounts))).toEqual({ included: true, vat, goodsWithoutVat })
  })

  it.each([0.01, 0.03, 9.99, 33.33, 57.62, 1234.56])('splits goods of %s to the cent', (subtotal) => {
    const { vat, goodsWithoutVat } = orderVat(order({ subtotal }))
    expect(toCents(vat) + toCents(goodsWithoutVat)).toBe(toCents(subtotal))
  })

  it('shows the VAT of an order staff entered, which is stored without one', () => {
    expect(orderVat(order({ subtotal: 121, tax: 0 }))).toEqual({ included: true, vat: 21, goodsWithoutVat: 100 })
  })

  it('keeps the stored VAT of an imported order on top of its goods', () => {
    expect(orderVat(imported({ subtotal: 110, discount: 10, delivery: 10, tax: 23.1, total: 133.1 })))
      .toEqual({ included: false, vat: 23.1, goodsWithoutVat: 100 })
  })

  it.each([undefined, 'manual'])('invents no VAT for imported net prices with provider %s', (paymentProvider) => {
    const historical = { ...imported({ subtotal: 100.03, discount: 0.02, delivery: 5.07, tax: 0, total: 105.08 }), paymentProvider }
    const vat = orderVat(historical)
    expect(vat).toEqual({ included: false, vat: 0, goodsWithoutVat: 100.01 })
    expect(toCents(vat.goodsWithoutVat) + toCents(historical.delivery) + toCents(vat.vat)).toBe(toCents(historical.total))
  })
})
