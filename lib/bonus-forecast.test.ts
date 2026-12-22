import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { productFindMany, promoCodeFindFirst, settingFindUnique } = vi.hoisted(() => ({
  productFindMany: vi.fn(),
  promoCodeFindFirst: vi.fn(),
  settingFindUnique: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    product: { findMany: productFindMany },
    promoCode: { findFirst: promoCodeFindFirst },
    keyValueSetting: { findUnique: settingFindUnique },
    brandLine: { findMany: vi.fn().mockResolvedValue([]) },
    productBrandLine: { findMany: vi.fn().mockResolvedValue([]) },
  },
}))

import { calculateCheckoutTotals } from '@/app/[lang]/checkout/checkout-totals'
import { type NewOrderVatModel } from './tax'
import { DEFAULT_BONUS_PROGRAM_CONFIG, type BonusProgramConfig } from './bonus-program'
import { getCartDrawerSummary } from './cart-drawer-summary'
import type { CartItem } from './cart-store'
import { prisma } from './prisma'
import { evaluatePromoCampaigns } from './promo-campaigns'
import { evaluatePromoCode, recomputeOrderPricing, resolveLineItems } from './server-pricing'

// The customer is promised points in the cart, the cart drawer and the checkout; the server
// credits them from the amount paid for goods. Both sides run here on the same order.

type Line = { id: string; price: number; quantity: number; bonusRate?: number }
type Scenario = {
  lines: Line[]
  campaign?: Record<string, unknown>
  promoPercent?: number
  balance?: number
  config?: Partial<BonusProgramConfig>
}

const campaignBase = {
  id: 'c1', name: 'Campaign', description: '', active: true, startDate: '2020-01-01', endDate: '2099-12-31',
  targetCategories: [], targetSubcategories: [], targetBrands: ['Brand'], minOrderAmount: 0, createdAt: '', updatedAt: '',
}
const percentCampaign = (discountPercent: number) => ({ ...campaignBase, type: 'discount', discountPercent })
const giftCampaign = {
  ...campaignBase, type: 'buy_x_get_y', discountPercent: 0, giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null,
}

async function run({ lines, campaign, promoPercent, balance = 0, config: overrides }: Scenario, vatModel: NewOrderVatModel) {
  const config = { ...DEFAULT_BONUS_PROGRAM_CONFIG, ...overrides }
  productFindMany.mockResolvedValue(lines.map(({ id, price, bonusRate = 0 }) => ({
    id, price, oldPrice: null, brand: 'Brand', category: 'hair', bulkPricingTiers: null, bonusRate,
    isActive: true, isDeleted: false, externalId: null, erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null,
  })))
  promoCodeFindFirst.mockResolvedValue(promoPercent === undefined ? null : {
    id: 'promo', code: 'SALE', active: true, discount: promoPercent, discountType: 'percentage', discountValue: null, maxDiscount: null,
    minOrder: 0, minEligibleAmount: 0, maxUses: null, perUserLimit: null, usedCount: 0, startsAt: null, expiresAt: null,
    appliesTo: 'all', productIds: [], brands: [], categories: [], subcategories: [], excludedProductIds: [],
    excludeSaleItems: false, firstOrderOnly: false,
  })
  settingFindUnique.mockImplementation(async ({ where }: { where: { key: string } }) => {
    if (where.key === 'promo-campaigns') return campaign ? { value: [campaign] } : null
    return where.key === 'bonusProgram' ? { value: config } : null
  })

  const request = lines.map(({ id, quantity }) => ({ id, quantity }))
  const resolved = await resolveLineItems(request)
  const offer = await evaluatePromoCampaigns(resolved, prisma)
  const code = promoPercent === undefined ? undefined : await evaluatePromoCode('SALE', resolved)
  const cartItems: CartItem[] = lines.map((line) => ({ ...line, lineKey: line.id, title: line.id, brand: 'Brand' }))

  const cart = getCartDrawerSummary(cartItems, [], offer.discount, config)
  const checkout = calculateCheckoutTotals({
    subtotal: cart.subtotal,
    vatModel,
    appliedPromo: code?.code,
    appliedPromoDiscountPct: code?.discount ?? null,
    campaignDiscount: offer.discount,
    campaignLineDiscounts: offer.lineDiscounts,
    campaignGiftRules: offer.giftRules,
    freeShipping: offer.freeShipping,
    deliveryMethod: 'courier_latvia',
    bonusApplicable: balance > 0,
    bonusApplied: balance > 0,
    bonusBalance: balance,
    maxBonusSpendPercent: config.maxSpendPercent,
    earnItems: lines,
    earnConfig: config,
  })
  const order = (withCode: boolean, bonusSpent: number) => recomputeOrderPricing({
    items: request, promoCode: withCode ? 'SALE' : null, deliveryMethod: 'courier_latvia', bonusSpent, userBonusBalance: balance,
  }, prisma, vatModel)

  const saved = await order(true, checkout.bonusSpentPoints)
  return {
    cart: cart.bonusToEarn,
    checkoutBeforePoints: checkout.bonusToEarn,
    checkout: checkout.adjustedBonusToEarn,
    // The cart knows neither the promo code nor the points the customer will spend.
    creditedWithoutCodeAndPoints: (await order(false, 0)).bonusEarned,
    creditedWithoutPoints: (await order(true, 0)).bonusEarned,
    credited: saved.bonusEarned,
    // The VAT shown at checkout is the VAT stored with the order.
    vat: { checkout: checkout.taxAmount, saved: saved.tax },
  }
}

describe('bonus forecast and VAT equal what the server credits and stores', () => {
  beforeEach(() => { vi.stubEnv('BUY_X_GET_Y_ENABLED', 'true') })
  afterEach(() => { vi.unstubAllEnvs() })

  const goods: Line[] = [{ id: 'a', price: 10, quantity: 2 }, { id: 'b', price: 10.98, quantity: 1 }]

  it.each<[string, Scenario, { cart: number; beforePoints: number; credited: number }]>([
    // 30.98 → 15.49 points
    ['no discount', { lines: goods }, { cart: 15, beforePoints: 15, credited: 15 }],
    // 30.98 − 25% = 23.23 → 11.6 points
    ['percent campaign', { lines: goods, campaign: percentCampaign(25) }, { cart: 11, beforePoints: 11, credited: 11 }],
    // 30.98 − 50% = 15.49 → 7.7 points
    ['promo code', { lines: goods, promoPercent: 50 }, { cart: 15, beforePoints: 7, credited: 7 }],
    // 1000 points = 10.00 off; delivery never earns: 20.98 paid for goods → 10.49 points
    ['spent points', { lines: goods, balance: 1000 }, { cart: 15, beforePoints: 15, credited: 10 }],
    // Two of the 10.00 and one 10.98: the cheapest unit is free → 20.98 → 10.49 points
    ['gift', { lines: goods, campaign: giftCampaign }, { cart: 10, beforePoints: 10, credited: 10 }],
    // 40.00 − 25% = 30.00, rate 7 per unit on half of the goods: (14 + 10) × 0.75 = 18 points
    ['fixed points per product with a discount',
      { lines: [{ id: 'a', price: 10, quantity: 2, bonusRate: 7 }, { id: 'b', price: 20, quantity: 1 }], campaign: percentCampaign(25) },
      { cart: 18, beforePoints: 18, credited: 18 }],
    // The minimum is checked against the paid amount: 30.98 passes, 23.23 does not.
    ['minimum reached only before the discount',
      { lines: goods, campaign: percentCampaign(25), config: { minOrderForEarn: 30 } }, { cart: 0, beforePoints: 0, credited: 0 }],
    ['limit per order', { lines: goods, config: { maxEarnPerOrder: 5 } }, { cart: 5, beforePoints: 5, credited: 5 }],
    ['configured rate', { lines: goods, config: { earnRatePercent: 2 } }, { cart: 61, beforePoints: 61, credited: 61 }],
    ['program switched off', { lines: goods, config: { enabled: false } }, { cart: 0, beforePoints: 0, credited: 0 }],
  ])('%s', async (_name, scenario, expected) => {
    const { vat, ...result } = await run(scenario, 'goods')
    const primary = await run(scenario, 'lines')
    expect(vat.checkout).toBe(vat.saved)
    expect(primary.vat.checkout).toBe(primary.vat.saved)
    expect({ ...primary, vat: undefined }).toEqual({ ...result, vat: undefined })

    expect(result).toEqual({
      cart: expected.cart,
      checkoutBeforePoints: expected.beforePoints,
      checkout: expected.credited,
      creditedWithoutCodeAndPoints: expected.cart,
      creditedWithoutPoints: expected.beforePoints,
      credited: expected.credited,
    })
  })
})
