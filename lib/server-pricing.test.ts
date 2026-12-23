import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

const {
  productFindManyMock,
  promoCodeFindFirstMock,
  keyValueSettingFindUniqueMock,
  brandLineFindManyMock,
  productBrandLineFindManyMock,
} = vi.hoisted(() => ({
  productFindManyMock: vi.fn(),
  promoCodeFindFirstMock: vi.fn(),
  keyValueSettingFindUniqueMock: vi.fn(),
  brandLineFindManyMock: vi.fn(),
  productBrandLineFindManyMock: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    product: { findMany: productFindManyMock },
    promoCode: { findFirst: promoCodeFindFirstMock },
    keyValueSetting: { findUnique: keyValueSettingFindUniqueMock },
    brandLine: { findMany: brandLineFindManyMock },
    productBrandLine: { findMany: productBrandLineFindManyMock },
  },
}))

import {
  resolveLineItems,
  getServerPromoDiscountPct,
  recomputeOrderPricing as recomputeForModel,
  evaluatePromoCode,
  InvalidVariantSelectionError,
  ProductUnavailableError,
} from './server-pricing'
import { buildVariantKey } from './product-variants'

const recomputeOrderPricing = (input: Parameters<typeof recomputeForModel>[0]) => recomputeForModel(input, undefined, 'lines')

beforeEach(() => {
  vi.clearAllMocks()
  brandLineFindManyMock.mockResolvedValue([])
  productBrandLineFindManyMock.mockResolvedValue([])
})

describe('fallback writer pricing', () => {
  it('uses the pinned model for a new order and leaves the total and points unchanged', async () => {
    productFindManyMock.mockResolvedValue([{ id: 'p1', price: 60.5, brand: 'Brand', category: 'hair',
      isActive: true, isDeleted: false, externalId: null, erpPriceMissing: false, bulkPricingTiers: null }])
    promoCodeFindFirstMock.mockResolvedValue(null)
    keyValueSettingFindUniqueMock.mockResolvedValue(null)
    const input = { items: [{ id: 'p1', quantity: 1 }], deliveryMethod: 'unisend', country: 'LV' as const, bonusSpent: 500, userBonusBalance: 500 }
    const fallback = await recomputeForModel(input, undefined, 'goods')
    const primary = await recomputeForModel(input, undefined, 'lines')
    expect(fallback).toMatchObject({ tax: 10.5, total: 57.5, bonusSpent: 500 })
    expect(primary.tax).toBe(9.98)
    expect({ ...fallback, tax: primary.tax }).toEqual(primary)
  })
})

describe('resolveLineItems', () => {
  it('uses catalog price and ignores client-supplied price', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 1000, bulkPricingTiers: null },
    ])
    const items = await resolveLineItems([{ id: 'p1', quantity: 2, price: 1 }])
    expect(items[0].price).toBe(1000)
    expect(items[0].fromCatalog).toBe(true)
  })

  it('applies bulk tier pricing by quantity', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 1000, bulkPricingTiers: [{ quantity: 10, pricePerUnit: 800 }] },
    ])
    const cheap = await resolveLineItems([{ id: 'p1', quantity: 5 }])
    expect(cheap[0].price).toBe(1000)
    const bulk = await resolveLineItems([{ id: 'p1', quantity: 12 }])
    expect(bulk[0].price).toBe(800)
  })

  it('falls back to sanitized client price when product missing from catalog', async () => {
    productFindManyMock.mockResolvedValue([])
    const items = await resolveLineItems([{ id: 'ghost', quantity: 1, price: 500 }])
    expect(items[0].price).toBe(500)
    expect(items[0].fromCatalog).toBe(false)
  })

  it('keeps oldPrice only when it is above the base price', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'sale', price: 6.5, oldPrice: 10, bulkPricingTiers: null },
      { id: 'equal', price: 7.3, oldPrice: 7.3, bulkPricingTiers: null },
      { id: 'lower', price: 7.3, oldPrice: 6.6, bulkPricingTiers: null },
    ])
    const items = await resolveLineItems([{ id: 'sale', quantity: 1 }, { id: 'equal', quantity: 1 }, { id: 'lower', quantity: 1 }])
    expect(items.map((item) => item.oldPrice)).toEqual([10, null, null])
  })

  it('judges oldPrice against the base price, not the bulk-tier price', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 10, oldPrice: 9, bulkPricingTiers: [{ quantity: 10, pricePerUnit: 8 }] },
    ])
    const items = await resolveLineItems([{ id: 'p1', quantity: 12 }])
    expect(items[0]).toMatchObject({ price: 8, oldPrice: null })
  })

  it('clamps negative client fallback price to 0', async () => {
    productFindManyMock.mockResolvedValue([])
    const items = await resolveLineItems([{ id: 'ghost', quantity: 1, price: -999 }])
    expect(items[0].price).toBe(0)
  })
})

describe('getServerPromoDiscountPct', () => {
  it('returns 0 for empty code', async () => {
    expect(await getServerPromoDiscountPct('', 1000)).toBe(0)
  })

  it('returns 0 when minOrder not met', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      code: 'SPRING20', discount: 20, minOrder: 2000, maxUses: null, usedCount: 0, expiresAt: null,
    })
    expect(await getServerPromoDiscountPct('SPRING20', 1500)).toBe(0)
  })

  it('returns discount when valid', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      code: 'WELCOME10', discount: 10, minOrder: 0, maxUses: null, usedCount: 0, expiresAt: null,
    })
    expect(await getServerPromoDiscountPct('welcome10', 1000)).toBe(10)
  })

  it('returns 0 when maxUses exhausted', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      code: 'X', discount: 50, minOrder: 0, maxUses: 5, usedCount: 5, expiresAt: null,
    })
    expect(await getServerPromoDiscountPct('X', 1000)).toBe(0)
  })
})

describe('recomputeOrderPricing', () => {
  it('recomputes totals from catalog and ignores tampered prices', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 1000, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 2, price: 1 }], // attacker tries price=1
      deliveryMethod: 'courier',
      userBonusBalance: null,
    })

    expect(r.subtotal).toBe(2000) // 1000 * 2, not 2
    expect(r.delivery).toBe(0) // free delivery from €100
    expect(r.tax).toBe(347.11) // VAT already included in price, extracted for display: 2000 - 2000/1.21
    expect(r.total).toBe(2000) // tax not added — it's already inside subtotal
  })

  it('charges the courier fee in euros below the free-delivery threshold', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 6, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'courier',
      userBonusBalance: null,
    })

    expect(r.delivery).toBe(10) // EUR 10, VAT included
    expect(r.total).toBe(16) // EUR 6 goods + EUR 10 courier
    expect(r.tax).toBe(2.78) // VAT of the goods line 1.04 + of the delivery line 1.74
  })

  it('applies free delivery from €100 of subtotal', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 100, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'courier',
      userBonusBalance: null,
    })

    expect(r.delivery).toBe(0)
    expect(r.total).toBe(100)
  })

  it('forbids bonus spend for guests (no balance)', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 1000, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      bonusSpent: 9999,
      userBonusBalance: null,
    })
    expect(r.bonusSpent).toBe(0)
  })

  it('caps bonus spend at the real user balance; discount is points * point value', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 1000, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      bonusSpent: 9999,
      userBonusBalance: 300,
    })
    expect(r.bonusSpent).toBe(300) // points
    expect(r.total).toBe(1000 - 3) // 300 points = €3.00; delivery free from €100
    expect(r.tax).toBe(173.03) // 173.55 of the goods less 0.52 of the points (an ATL line)
  })

  it('caps bonus spend at the order total converted to points', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 10, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      bonusSpent: 999999,
      userBonusBalance: 999999,
    })
    expect(r.bonusSpent).toBe(1000) // €10 order = max 1000 points
    expect(r.total).toBe(0)
  })

  it('computes bonusEarned from catalog bonusRate (no bonus spent)', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 1000, bulkPricingTiers: null, bonusRate: 5 },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 3 }],
      deliveryMethod: 'pickup',
      userBonusBalance: null,
    })
    expect(r.bonusEarned).toBe(15) // 5 * 3
  })

  it('scales bonusEarned down when points are spent', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 1000, bulkPricingTiers: null, bonusRate: 10 },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    // grandTotal = 1000 (pickup); spend 50000 points = €500 -> total 500
    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      bonusSpent: 50000,
      userBonusBalance: 50000,
    })
    expect(r.bonusSpent).toBe(50000)
    expect(r.total).toBe(500)
    expect(r.bonusEarned).toBe(Math.round((10 * 500) / 1000)) // base 10 scaled = 5
  })

  it('falls back to 0.5% of item subtotal when bonusRate is null', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 200, bulkPricingTiers: null, bonusRate: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      userBonusBalance: null,
    })
    expect(r.bonusEarned).toBe(100) // 0.5% of €200 = €1 = 100 points
  })

  it('earns visible points on a small order (€60 -> 30 points)', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 60, bulkPricingTiers: null, bonusRate: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      userBonusBalance: null,
    })
    expect(r.bonusEarned).toBe(30) // 0.5% of €60 = €0.30 = 30 points
  })

  it('mixes explicit bonusRate items with percent-fallback items', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 100, bulkPricingTiers: null, bonusRate: 10 },
      { id: 'p2', price: 200, bulkPricingTiers: null, bonusRate: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [
        { id: 'p1', quantity: 1 },
        { id: 'p2', quantity: 1 },
      ],
      deliveryMethod: 'pickup',
      userBonusBalance: null,
    })
    expect(r.bonusEarned).toBe(110) // 10 + 100 (0.5% of €200 in points)
  })

  it('scales fallback earn down when points are spent', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 400, bulkPricingTiers: null, bonusRate: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    // base = 200 points; grandTotal €400 (pickup), spend 20000 points = €200 -> total €200
    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      bonusSpent: 20000,
      userBonusBalance: 20000,
    })
    expect(r.bonusEarned).toBe(100) // round(200 * 200 / 400)
  })

  it('applies a valid promo discount', async () => {
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 1000, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue({
      code: 'WELCOME10', discount: 10, minOrder: 0, maxUses: null, usedCount: 0, expiresAt: null,
    })

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      promoCode: 'WELCOME10',
      deliveryMethod: 'pickup',
      userBonusBalance: null,
    })
    expect(r.discount).toBe(100)
    expect(r.promoApplied).toBe(true)
    expect(r.delivery).toBe(0)
    expect(r.tax).toBe(156.19) // goods line 173.55 less the order discount as an ATL line 17.36
    expect(r.total).toBe(900) // tax already included, not added
  })
})

describe('evaluatePromoCode targeting', () => {
  it('applies a parent-line promo to products linked to a child series', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      id: 'promo-line', code: 'LINE20', active: true, discount: 20, discountValue: 20,
      discountType: 'percentage', maxDiscount: null, minOrder: 0, minEligibleAmount: 0,
      maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, perUserLimit: null,
      firstOrderOnly: false, appliesTo: 'brand_lines', brandLineIds: ['parent'],
      brands: [], categories: [], subcategories: [], productIds: [], excludedProductIds: [], excludeSaleItems: false,
    })
    brandLineFindManyMock.mockResolvedValue([{ id: 'parent', parentId: null }, { id: 'child', parentId: 'parent' }])
    productBrandLineFindManyMock.mockResolvedValue([{ productId: 'p1', brandLineId: 'child', status: 'active' }])
    const result = await evaluatePromoCode('LINE20', [
      { id: 'p1', price: 100, quantity: 1, brand: 'Acme', category: 'hair', bonusRate: 0, fromCatalog: true },
      { id: 'p2', price: 200, quantity: 1, brand: 'Acme', category: 'hair', bonusRate: 0, fromCatalog: true },
    ])
    expect(result).toMatchObject({ valid: true, eligibleAmount: 100, discount: 20 })
  })

  it('ANDs product-line membership with the other rule dimensions and honors exclusions', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      id: 'promo-rules-line', code: 'ACME-LINE', active: true, discount: 10, discountValue: 10,
      discountType: 'percentage', maxDiscount: null, minOrder: 0, minEligibleAmount: 0,
      maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, perUserLimit: null,
      firstOrderOnly: false, appliesTo: 'rules', brandLineIds: ['parent'], brands: ['Acme'],
      categories: [], subcategories: [], productIds: [], excludedProductIds: ['excluded'], excludeSaleItems: false,
    })
    brandLineFindManyMock.mockResolvedValue([{ id: 'parent', parentId: null }, { id: 'child', parentId: 'parent' }])
    productBrandLineFindManyMock.mockResolvedValue([
      { productId: 'eligible', brandLineId: 'child', status: 'active' },
      { productId: 'wrong-brand', brandLineId: 'child', status: 'active' },
      { productId: 'excluded', brandLineId: 'child', status: 'active' },
    ])
    const result = await evaluatePromoCode('ACME-LINE', [
      { id: 'eligible', price: 100, quantity: 1, brand: 'Acme', category: 'hair', bonusRate: 0, fromCatalog: true },
      { id: 'wrong-brand', price: 200, quantity: 1, brand: 'Other', category: 'hair', bonusRate: 0, fromCatalog: true },
      { id: 'excluded', price: 300, quantity: 1, brand: 'Acme', category: 'hair', bonusRate: 0, fromCatalog: true },
    ])
    expect(result).toMatchObject({ valid: true, eligibleAmount: 100, discount: 10 })
  })

  it('ignores stale hidden filters after scope is changed to the entire cart', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      id: 'promo-all', code: 'ALL10', active: true, discount: 10, discountValue: 10,
      discountType: 'percentage', maxDiscount: null, minOrder: 0, minEligibleAmount: 0,
      maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, perUserLimit: null,
      firstOrderOnly: false, appliesTo: 'all', brands: ['Stale brand'], categories: ['face'],
      subcategories: ['masks'], productIds: ['stale-id'], excludedProductIds: [], excludeSaleItems: false,
    })
    const result = await evaluatePromoCode('ALL10', [
      { id: 'p1', price: 100, quantity: 1, brand: 'Acme', category: 'hair', subcategory: 'shampoos', bonusRate: 0, fromCatalog: true },
    ])
    expect(result).toMatchObject({ valid: true, eligibleAmount: 100, discount: 10 })
  })

  it('combines brand and subcategory filters with AND semantics', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      id: 'promo-rules', code: 'ACME-SHAMPOO', active: true, discount: 10, discountValue: 10,
      discountType: 'percentage', maxDiscount: null, minOrder: 0, minEligibleAmount: 0,
      maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, perUserLimit: null,
      firstOrderOnly: false, appliesTo: 'rules', brands: ['Acme'], categories: [], subcategories: ['shampoos'],
      productIds: [], excludedProductIds: [], excludeSaleItems: false,
    })
    const result = await evaluatePromoCode('ACME-SHAMPOO', [
      { id: 'p1', price: 100, quantity: 1, brand: 'Acme', category: 'hair', subcategory: 'shampoos', bonusRate: 0, fromCatalog: true },
      { id: 'p2', price: 200, quantity: 1, brand: 'Acme', category: 'hair', subcategory: 'masks', bonusRate: 0, fromCatalog: true },
      { id: 'p3', price: 300, quantity: 1, brand: 'Other', category: 'hair', subcategory: 'shampoos', bonusRate: 0, fromCatalog: true },
    ])
    expect(result).toMatchObject({ valid: true, eligibleAmount: 100, discount: 10 })
  })

  it('discounts only products of selected brands', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      id: 'promo-1', code: 'BRAND20', active: true, discount: 20, discountValue: 20,
      discountType: 'percentage', maxDiscount: null, minOrder: 0, minEligibleAmount: 0,
      maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, perUserLimit: null,
      firstOrderOnly: false, appliesTo: 'brands', brands: ['Acme'], categories: [], productIds: [],
      excludedProductIds: [], excludeSaleItems: false,
    })
    const result = await evaluatePromoCode('BRAND20', [
      { id: 'p1', price: 100, quantity: 1, brand: 'Acme', category: 'hair', bonusRate: 0, fromCatalog: true },
      { id: 'p2', price: 200, quantity: 1, brand: 'Other', category: 'hair', bonusRate: 0, fromCatalog: true },
    ])
    expect(result).toMatchObject({ valid: true, eligibleAmount: 100, discount: 20 })
  })

  it('caps a fixed discount at the eligible subtotal and excludes sale items', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      id: 'promo-2', code: 'FIXED50', active: true, discount: 50, discountValue: 50,
      discountType: 'fixed', maxDiscount: null, minOrder: 0, minEligibleAmount: 0,
      maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, perUserLimit: null,
      firstOrderOnly: false, appliesTo: 'all', brands: [], categories: [], productIds: [],
      excludedProductIds: [], excludeSaleItems: true,
    })
    const result = await evaluatePromoCode('FIXED50', [
      { id: 'sale', price: 40, oldPrice: 60, quantity: 1, brand: 'A', category: 'hair', bonusRate: 0, fromCatalog: true },
      { id: 'regular', price: 30, oldPrice: null, quantity: 1, brand: 'A', category: 'hair', bonusRate: 0, fromCatalog: true },
    ])
    expect(result).toMatchObject({ valid: true, eligibleAmount: 30, discount: 30 })
  })

  it('does not treat an item as sale when its oldPrice is not above the base price', async () => {
    promoCodeFindFirstMock.mockResolvedValue({
      id: 'promo-3', code: 'NOSALE10', active: true, discount: 10, discountValue: 10,
      discountType: 'percentage', maxDiscount: null, minOrder: 0, minEligibleAmount: 0,
      maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, perUserLimit: null,
      firstOrderOnly: false, appliesTo: 'all', brands: [], categories: [], productIds: [],
      excludedProductIds: [], excludeSaleItems: true,
    })
    productFindManyMock.mockResolvedValue([
      { id: 'stale', price: 7.3, oldPrice: 6.6, bulkPricingTiers: null },
      { id: 'sale', price: 6.5, oldPrice: 10, bulkPricingTiers: null },
    ])
    const items = await resolveLineItems([{ id: 'stale', quantity: 1 }, { id: 'sale', quantity: 1 }])
    const result = await evaluatePromoCode('NOSALE10', items)
    expect(result).toMatchObject({ valid: true, eligibleAmount: 7.3 })
  })
})

describe('recomputeOrderPricing — admin-configured bonus program (KeyValueSetting)', () => {
  const mockBonusConfig = (value: Record<string, unknown> | null) => {
    keyValueSettingFindUniqueMock.mockResolvedValue(value ? { value } : null)
  }

  it('disables earning and spending entirely when the admin turns the program off', async () => {
    mockBonusConfig({ enabled: false })
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 100, bulkPricingTiers: null, bonusRate: 10 },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      bonusSpent: 9999,
      userBonusBalance: 9999,
    })

    expect(r.bonusSpent).toBe(0)
    expect(r.bonusEarned).toBe(0)
  })

  it('caps bonus spend at the admin-configured max-spend-percent, not 100%', async () => {
    mockBonusConfig({ enabled: true, maxSpendPercent: 20 })
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 100, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      bonusSpent: 999999,
      userBonusBalance: 999999,
    })

    expect(r.bonusSpent).toBe(2000) // 20% of €100 = €20 = 2000 points
  })

  it('withholds earning below the admin-configured minimum order amount', async () => {
    mockBonusConfig({ enabled: true, minOrderForEarn: 500 })
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 100, bulkPricingTiers: null, bonusRate: 10 },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      userBonusBalance: null,
    })

    expect(r.bonusEarned).toBe(0)
  })

  it('caps bonusEarned at the admin-configured max-earn-per-order', async () => {
    mockBonusConfig({ enabled: true, maxEarnPerOrder: 50 })
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 100, bulkPricingTiers: null, bonusRate: 1000 },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      userBonusBalance: null,
    })

    expect(r.bonusEarned).toBe(50)
  })

  it('blocks redemption when the balance is under the admin-configured minimum to spend', async () => {
    mockBonusConfig({ enabled: true, minPointsToSpend: 500 })
    productFindManyMock.mockResolvedValue([
      { id: 'p1', price: 100, bulkPricingTiers: null },
    ])
    promoCodeFindFirstMock.mockResolvedValue(null)

    const r = await recomputeOrderPricing({
      items: [{ id: 'p1', quantity: 1 }],
      deliveryMethod: 'pickup',
      bonusSpent: 100,
      userBonusBalance: 100,
    })

    expect(r.bonusSpent).toBe(0)
  })
})

describe('recomputeOrderPricing — ERP B2B price sellability', () => {
  const erpRow = { id: 'erp1', price: 12, oldPrice: 15, brand: 'Matrix', category: 'hair', bulkPricingTiers: null, bonusRate: null, isActive: true, isDeleted: false, externalId: 'M604', erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null as number | null }
  const activeCampaign = {
    id: 'matrix', name: 'Matrix', description: '', type: 'discount', discountPercent: 50, active: true,
    startDate: '2020-01-01', endDate: '2099-12-31', targetCategories: [], targetSubcategories: [], targetBrands: ['Matrix'],
    minOrderAmount: 0, createdAt: '', updatedAt: '',
  }

  it('queries only purchasable products (active, not deleted, valid B2B price)', async () => {
    productFindManyMock.mockResolvedValue([erpRow])
    await resolveLineItems([{ id: 'erp1', quantity: 1 }])
    expect(productFindManyMock).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: { in: ['erp1'] },
        isActive: true,
        isDeleted: false,
        OR: [{ externalId: null }, { erpPriceMissing: false }, { manualPriceApproved: true }],
      },
    }))
  })

  it('A: prices an ERP product with a valid price2 normally', async () => {
    productFindManyMock.mockResolvedValue([{ ...erpRow, price: 7.3 }])
    const r = await recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 1 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r.subtotal).toBe(7.3)
  })

  it('B/F: rejects a product whose ERP price2 is missing — the kept 12.00 is never charged', async () => {
    productFindManyMock.mockResolvedValue([{ ...erpRow, erpPriceMissing: true }])
    await expect(recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 1, price: 12 }], deliveryMethod: 'pickup', userBonusBalance: null }))
      .rejects.toMatchObject({ name: 'ProductUnavailableError', items: ['erp1'] })
  })

  it('C: sells at the local price once an admin approved exactly that price', async () => {
    productFindManyMock.mockResolvedValue([{ ...erpRow, erpPriceMissing: true, manualPriceApproved: true, manualApprovedPrice: 12 }])
    const r = await recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 2 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r.subtotal).toBe(24)
  })

  it('rejects an approved product whose price changed after the approval (stale approval)', async () => {
    productFindManyMock.mockResolvedValue([{ ...erpRow, price: 35.5, erpPriceMissing: true, manualPriceApproved: true, manualApprovedPrice: 31.5 }])
    await expect(recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 1 }], deliveryMethod: 'pickup', userBonusBalance: null }))
      .rejects.toBeInstanceOf(ProductUnavailableError)
  })

  it('E: rejects an inactive product with a normal price and stock', async () => {
    productFindManyMock.mockResolvedValue([{ ...erpRow, isActive: false }])
    await expect(recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 1, price: 12 }], deliveryMethod: 'pickup', userBonusBalance: null }))
      .rejects.toBeInstanceOf(ProductUnavailableError)
  })

  it('F: rejects a stale-cart line even if the client resends the old price', async () => {
    productFindManyMock.mockResolvedValue([])
    await expect(recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 1, price: 12 }], deliveryMethod: 'pickup', userBonusBalance: null }))
      .rejects.toMatchObject({ items: ['erp1'] })
  })

  it('G: an active promo campaign or promo code cannot make it sellable — rejected before any discount runs', async () => {
    productFindManyMock.mockResolvedValue([{ ...erpRow, erpPriceMissing: true }])
    keyValueSettingFindUniqueMock.mockResolvedValue({ value: [activeCampaign] })
    promoCodeFindFirstMock.mockResolvedValue({ id: 'promo', code: 'SALE', active: true, discount: 50, discountType: 'percent', minOrder: 0, maxUses: null, usedCount: 0 })
    await expect(recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 1 }], promoCode: 'SALE', deliveryMethod: 'pickup', userBonusBalance: null }))
      .rejects.toBeInstanceOf(ProductUnavailableError)
    expect(promoCodeFindFirstMock).not.toHaveBeenCalled()
    expect(keyValueSettingFindUniqueMock).not.toHaveBeenCalled()
  })

  it('H: a bulk-tier price cannot make it sellable', async () => {
    productFindManyMock.mockResolvedValue([{ ...erpRow, erpPriceMissing: true, bulkPricingTiers: [{ quantity: 2, pricePerUnit: 5 }] }])
    await expect(recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 10 }], deliveryMethod: 'pickup', userBonusBalance: null }))
      .rejects.toBeInstanceOf(ProductUnavailableError)
  })

  it('I: an unlinked product (externalId = NULL) is not blocked by the ERP rule', async () => {
    productFindManyMock.mockResolvedValue([{ ...erpRow, externalId: null, erpPriceMissing: true, price: 9 }])
    const r = await recomputeOrderPricing({ items: [{ id: 'erp1', quantity: 1 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r.subtotal).toBe(9)
  })
})

describe('recomputeOrderPricing — second_item_discount campaigns', () => {
  const row = (id: string, price: number, extra: Record<string, unknown> = {}) => ({
    id, price, oldPrice: null, brand: 'Kemon', category: 'hair', bulkPricingTiers: null, bonusRate: 0,
    isActive: true, isDeleted: false, externalId: null, erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null, ...extra,
  })
  const secondItem = {
    id: 'kemon-2nd', name: 'Kemon 2nd', description: '', type: 'second_item_discount', discountPercent: 50, active: true,
    startDate: '2020-01-01', endDate: '2099-12-31', targetCategories: [], targetSubcategories: [], targetBrands: ['Kemon'],
    minOrderAmount: 0, createdAt: '', updatedAt: '',
  }
  const promo = (discount: number) => ({
    id: 'promo', code: 'SALE', active: true, discount, discountType: 'percentage', discountValue: null, maxDiscount: null,
    minOrder: 0, minEligibleAmount: 0, maxUses: null, perUserLimit: null, usedCount: 0, startsAt: null, expiresAt: null,
    appliesTo: 'all', productIds: [], brands: [], categories: [], subcategories: [], excludedProductIds: [],
    excludeSaleItems: false, firstOrderOnly: false,
  })
  const campaigns = (...value: unknown[]) => keyValueSettingFindUniqueMock.mockImplementation(
    async ({ where }: { where: { key: string } }) => (where.key === 'promo-campaigns' ? { value } : null),
  )

  it('computes the discount from catalog prices, ignores client prices and keeps total = subtotal − discount + delivery', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10), row('b', 6)])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns(secondItem)
    const r = await recomputeOrderPricing({
      items: [{ id: 'a', quantity: 2, price: 0.01 }, { id: 'b', quantity: 2, price: 0.01 }],
      deliveryMethod: 'courier',
      userBonusBalance: null,
    })
    expect(r.subtotal).toBe(32)
    expect(r.discount).toBe(8) // (10,10) and (6,6): 5 + 3
    expect(r.lineDiscounts).toEqual([
      { index: 0, campaignId: 'kemon-2nd', discountedUnits: 1, discount: 5 },
      { index: 1, campaignId: 'kemon-2nd', discountedUnits: 1, discount: 3 },
    ])
    expect(r.lineDiscounts!.reduce((sum, line) => sum + line.discount, 0)).toBe(r.discount)
    expect(r.delivery).toBe(10)
    expect(r.total).toBe(34)
    expect(r.campaignApplied).toBe(true)
    expect(r.promoApplied).toBe(false)
  })

  it('keeps the second-item discount inside its line for the VAT (rules of 23.12.2026), unlike a promo code', async () => {
    productFindManyMock.mockResolvedValue([row('a', 12.5)])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns(secondItem)
    const second = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 2 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(second).toMatchObject({ discount: 6.25, total: 18.75, tax: 3.25 }) // VAT of the line 18.75; as an ATL line it would be 3.26
    promoCodeFindFirstMock.mockResolvedValue(promo(25))
    campaigns()
    const code = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 2 }], promoCode: 'SALE', deliveryMethod: 'pickup', userBonusBalance: null })
    expect(code).toMatchObject({ discount: 6.25, total: 18.75, tax: 3.26, promoApplied: true })
  })

  it('applies to the post-bulk-tier unit price', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10, { bulkPricingTiers: [{ quantity: 4, pricePerUnit: 8 }] })])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns(secondItem)
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 4 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r.subtotal).toBe(32)
    expect(r.discount).toBe(8) // 2 discounted units × 8 × 50%
  })

  it('a larger promo code wins and the second-item split is not stored', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10)])
    promoCodeFindFirstMock.mockResolvedValue(promo(40))
    campaigns(secondItem)
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 2 }], promoCode: 'SALE', deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r.discount).toBe(8)
    expect(r.promoApplied).toBe(true)
    expect(r.lineDiscounts).toBeUndefined()
  })

  it('a smaller promo code loses to the second-item discount; the two never add up', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10)])
    promoCodeFindFirstMock.mockResolvedValue(promo(10))
    campaigns(secondItem)
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 2 }], promoCode: 'SALE', deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r.discount).toBe(5)
    expect(r.promoApplied).toBe(false)
    expect(r.total).toBe(15)
  })

  it('keeps free shipping from a free-shipping campaign', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10)])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns(secondItem, { ...secondItem, id: 'ship', type: 'free_shipping', targetBrands: [], discountPercent: 0 })
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 2 }], deliveryMethod: 'courier', userBonusBalance: null })
    expect(r.delivery).toBe(0)
    expect(r.discount).toBe(5)
    expect(r.total).toBe(15)
  })

  it('gives the cheaper unit for free at 100% without a negative total', async () => {
    productFindManyMock.mockResolvedValue([row('a', 19.99), row('b', 0.01)])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns({ ...secondItem, discountPercent: 100 })
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 1 }, { id: 'b', quantity: 1 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r.discount).toBe(0.01)
    expect(r.total).toBe(19.99)
  })
})

describe('recomputeOrderPricing — buy_x_get_y campaigns', () => {
  const row = (id: string, price: number, extra: Record<string, unknown> = {}) => ({
    id, price, oldPrice: null, brand: 'Kallos', category: 'hair', bulkPricingTiers: null, bonusRate: 0,
    isActive: true, isDeleted: false, externalId: null, erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null, ...extra,
  })
  const gift = {
    id: 'plex', name: 'Plex 2+1', description: '', type: 'buy_x_get_y', giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null,
    discountPercent: 0, active: true, startDate: '2020-01-01', endDate: '2099-12-31', targetCategories: [], targetSubcategories: [], targetBrands: ['Kallos'],
    minOrderAmount: 0, createdAt: '', updatedAt: '',
  }
  const campaigns = (...value: unknown[]) => keyValueSettingFindUniqueMock.mockImplementation(
    async ({ where }: { where: { key: string } }) => (where.key === 'promo-campaigns' ? { value } : null),
  )
  const promo = (discount: number) => ({
    id: 'promo', code: 'SALE', active: true, discount, discountType: 'percentage', discountValue: null, maxDiscount: null,
    minOrder: 0, minEligibleAmount: 0, maxUses: null, perUserLimit: null, usedCount: 0, startsAt: null, expiresAt: null,
    appliesTo: 'all', productIds: [], brands: [], categories: [], subcategories: [], excludedProductIds: [],
    excludeSaleItems: false, firstOrderOnly: false,
  })

  beforeEach(() => { vi.stubEnv('BUY_X_GET_Y_ENABLED', 'true') })
  afterEach(() => { vi.unstubAllEnvs() })

  it('keeps the normal price, takes the free unit off as a discount and extracts VAT from what is paid', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10), row('b', 6)])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns(gift)
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 2, price: 0.01 }, { id: 'b', quantity: 1, price: 0.01 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r).toMatchObject({ subtotal: 26, discount: 6, total: 20, tax: 3.47, campaignApplied: true, campaignName: 'Plex 2+1' })
    expect(r.items.map((item) => item.price)).toEqual([10, 6])
    expect(r.lineDiscounts).toEqual([{ index: 1, campaignId: 'plex', discountedUnits: 1, discount: 6 }])
  })

  it('counts the free unit inside its line, the delivery and the points in the VAT', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10), row('b', 6)])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns(gift)
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 2 }, { id: 'b', quantity: 1 }], deliveryMethod: 'courier', bonusSpent: 500, userBonusBalance: 500 })
    expect(r).toMatchObject({ subtotal: 26, discount: 6, delivery: 10, bonusSpent: 500, total: 25 })
    expect(r.tax).toBe(4.34) // 3.47 + 0 for the free unit + 1.74 delivery - 0.87 points
  })

  it('uses the bulk-tier price of the line', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10, { bulkPricingTiers: [{ quantity: 3, pricePerUnit: 8 }] })])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns(gift)
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 3 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r).toMatchObject({ subtotal: 24, discount: 8, total: 16 })
  })

  it.each([[50, 15, true], [10, 10, false]])('with a %i%% promo code only the better option applies', async (percent, discount, promoApplied) => {
    productFindManyMock.mockResolvedValue([row('a', 10)])
    promoCodeFindFirstMock.mockResolvedValue(promo(percent))
    campaigns(gift)
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 3 }], promoCode: 'SALE', deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r).toMatchObject({ discount, promoApplied })
  })

  it('separates the variants of one product for identical products', async () => {
    productFindManyMock.mockResolvedValue([row('a', 10, { technicalSpecs: { __variantGroupsJson: JSON.stringify([{ name: 'Color', required: true, options: [{ value: 'Red' }, { value: 'Blue' }] }]) } })])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns({ ...gift, giftMechanic: 'same_product' })
    const price = (blueKey: string) => recomputeOrderPricing({
      items: [{ id: 'a', quantity: 2, variantKey: '[["Color","Red"]]' }, { id: 'a', quantity: 1, variantKey: blueKey }], deliveryMethod: 'pickup', userBonusBalance: null,
    })
    expect((await price('[["Color","Blue"]]')).discount).toBe(0)
    expect((await price('[["Color","Red"]]')).discount).toBe(10)
  })

  it('changes nothing while the switch is off', async () => {
    vi.stubEnv('BUY_X_GET_Y_ENABLED', undefined)
    productFindManyMock.mockResolvedValue([row('a', 10)])
    promoCodeFindFirstMock.mockResolvedValue(null)
    campaigns(gift)
    const r = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 3 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r).toMatchObject({ discount: 0, total: 30, campaignApplied: false })
  })
})

describe('recomputeOrderPricing — split of a percent or promo discount by line', () => {
  const row = (id: string, price: number, extra: Record<string, unknown> = {}) => ({
    id, price, oldPrice: null, brand: 'X', category: 'hair', subcategory: 'shampoos', bulkPricingTiers: null, bonusRate: 0,
    isActive: true, isDeleted: false, externalId: null, erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null, ...extra,
  })
  const rows = [row('a', 12.35), row('b', 9.99, { brand: 'Other', category: 'face', subcategory: 'creams' }), row('c', 7.77)]
  const campaign = (patch: object) => keyValueSettingFindUniqueMock.mockImplementation(async ({ where }: { where: { key: string } }) => (where.key === 'promo-campaigns' ? { value: [{
    id: 'sale', name: 'Sale', description: '', type: 'discount', discountPercent: 35, active: true, startDate: '2020-01-01', endDate: '',
    targetCategories: [], targetSubcategories: [], targetBrands: [], minOrderAmount: 0, createdAt: '', updatedAt: '', ...patch,
  }] } : null))
  const promo = (patch: object) => promoCodeFindFirstMock.mockResolvedValue({
    id: 'promo', code: 'SALE', active: true, discount: 10, discountType: 'percentage', discountValue: null, maxDiscount: null,
    minOrder: 0, minEligibleAmount: 0, maxUses: null, perUserLimit: null, usedCount: 0, startsAt: null, expiresAt: null,
    appliesTo: 'all', productIds: [], brands: [], categories: [], subcategories: [], brandLineIds: [], excludedProductIds: [],
    excludeSaleItems: false, firstOrderOnly: false, ...patch,
  })
  const price = async (promoCode?: string) => {
    const result = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 2 }, { id: 'b', quantity: 1 }, { id: 'c', quantity: 1 }], promoCode, deliveryMethod: 'pickup', userBonusBalance: null })
    if (result.discountShares) {
      expect(result.discountShares.reduce((sum, share) => sum + Math.round(share * 100), 0)).toBe(Math.round(result.discount * 100))
    }
    return result
  }
  beforeEach(() => {
    productFindManyMock.mockResolvedValue(rows)
    promoCodeFindFirstMock.mockResolvedValue(null)
    keyValueSettingFindUniqueMock.mockResolvedValue(null)
    brandLineFindManyMock.mockResolvedValue([{ id: 'parent', parentId: null }, { id: 'child', parentId: 'parent' }])
    productBrandLineFindManyMock.mockResolvedValue([{ productId: 'c', brandLineId: 'child', status: 'active' }])
  })

  it.each([
    ['brand', { targetBrands: ['x'] }, [8.64, 0, 2.72]],
    ['category', { targetCategories: ['face'] }, [0, 3.5, 0]],
    ['product line', { targetBrandLineIds: ['parent'] }, [0, 0, 2.72]],
  ])('puts a percent campaign for a %s only on its products', async (_, patch, shares) => {
    campaign(patch)
    const result = await price()
    expect(result.discountShares).toEqual(shares)
    expect(result.lineDiscounts).toBeUndefined()
  })

  const campaigns = (...value: Array<Record<string, unknown>>) => keyValueSettingFindUniqueMock.mockImplementation(async ({ where }: { where: { key: string } }) => (where.key === 'promo-campaigns' ? { value: value.map((patch) => ({
    name: 'Sale', description: '', type: 'discount', active: true, startDate: '2020-01-01', endDate: '',
    targetCategories: [], targetSubcategories: [], targetBrands: [], minOrderAmount: 0, createdAt: '', updatedAt: '', ...patch,
  })) } : null))
  const twoBrands = [{ id: 'one', discountPercent: 25, targetBrands: ['x'] }, { id: 'two', discountPercent: 35, targetBrands: ['Other'] }]

  it('adds up percent campaigns on different brands with their split and conditions', async () => {
    productFindManyMock.mockResolvedValue([row('a', 100), row('b', 100, { brand: 'Other' })])
    campaigns(...twoBrands)
    const result = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 1 }, { id: 'b', quantity: 1 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(result).toMatchObject({ subtotal: 200, discount: 60, total: 140, campaignApplied: true, promoApplied: false })
    expect(result.lineDiscounts?.map((line) => line.discount)).toEqual([25, 35])
    expect(result.lineTerms?.map((line) => line.terms[0].percent)).toEqual([25, 35])
    expect(result.discountShares).toBeUndefined()
  })

  it.each([[29, false, 60], [30, true, 60], [31, true, 62]])('compares a %i%% promo code with all campaigns together', async (discount, promoApplied, expected) => {
    productFindManyMock.mockResolvedValue([row('a', 100), row('b', 100, { brand: 'Other' })])
    campaigns(...twoBrands)
    promo({ discount })
    const result = await recomputeOrderPricing({ items: [{ id: 'a', quantity: 1 }, { id: 'b', quantity: 1 }], promoCode: 'SALE', deliveryMethod: 'pickup', userBonusBalance: null })
    expect(result).toMatchObject({ discount: expected, promoApplied })
    expect(Boolean(result.lineTerms)).toBe(!promoApplied)
  })

  it('spreads a discount on everything over all lines', async () => {
    campaign({})
    expect((await price()).discountShares?.every((share) => share > 0)).toBe(true)
  })

  it.each([
    ['products', { appliesTo: 'products', productIds: ['a'] }, [2.47, 0, 0]],
    ['brands', { appliesTo: 'brands', brands: ['Other'] }, [0, 1, 0]],
    ['categories, fixed amount', { appliesTo: 'categories', categories: ['hair'], discountType: 'fixed', discountValue: 5 }, [3.8, 0, 1.2]],
    ['product lines', { appliesTo: 'brand_lines', brandLineIds: ['parent'] }, [0, 0, 0.78]],
    ['all except one product', { excludedProductIds: ['a'] }, [0, 1, 0.78]],
    ['a capped percentage', { appliesTo: 'products', productIds: ['a', 'c'], maxDiscount: 1 }, [0.76, 0, 0.24]],
  ])('puts a promo code for %s only on the goods it covers', async (_, patch, shares) => {
    promo(patch)
    const result = await price('SALE')
    expect(result.promoApplied).toBe(true)
    expect(result.discountShares).toEqual(shares)
  })

  it('follows the discount that won, and is absent without one', async () => {
    campaign({ targetBrands: ['Other'] })
    promo({ appliesTo: 'products', productIds: ['a'], discount: 50 })
    expect((await price('SALE')).discountShares).toEqual([12.35, 0, 0])
    promo({ appliesTo: 'products', productIds: ['a'], discount: 1 })
    expect((await price('SALE')).discountShares).toEqual([0, 3.5, 0])
    keyValueSettingFindUniqueMock.mockResolvedValue(null)
    expect((await price()).discountShares).toBeUndefined()
  })
})

describe('getCatalogPrices — variant-linked products', () => {
  type Row = { id: string; price: number; isActive: boolean; isDeleted: boolean; technicalSpecs: Record<string, string> | null; [key: string]: unknown }
  const base = { oldPrice: null, brand: 'Synthetic', category: 'hair', bulkPricingTiers: null, bonusRate: null, externalId: null, erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null }
  const linkedGroups = (childIds: string[]) => JSON.stringify([{
    name: 'Shade', required: true, options: childIds.map((productId, index) => ({ value: `Shade ${index + 1}`, productId })),
  }])
  const parent = (over: Partial<Row> = {}): Row => ({ ...base, id: 'vp-parent', price: 50, isActive: true, isDeleted: false, technicalSpecs: { __variantGroupsJson: linkedGroups(['vp-c1', 'vp-c2']) }, ...over })
  const child = (id: string, price: number, over: Partial<Row> = {}): Row => ({ ...base, id, price, isActive: true, isDeleted: false, technicalSpecs: { __variantParentId: 'vp-parent' }, ...over })

  /** A tiny Product table: honours `id in` and the purchasable flags of the where clause. */
  function table(rows: Row[]) {
    productFindManyMock.mockImplementation(async ({ where }: { where: { id: { in: string[] }; isActive?: boolean; isDeleted?: boolean } }) =>
      rows.filter((row) => where.id.in.includes(row.id)
        && (where.isActive === undefined || row.isActive === where.isActive)
        && (where.isDeleted === undefined || row.isDeleted === where.isDeleted)))
  }
  const order = (id: string) => recomputeOrderPricing({ items: [{ id, quantity: 1 }], deliveryMethod: 'pickup', userBonusBalance: null })

  it('never sells a parent with a linked group itself', async () => {
    table([parent(), child('vp-c1', 7.3), child('vp-c2', 8.4)])
    await expect(order('vp-parent')).rejects.toMatchObject({ name: 'ProductUnavailableError', items: ['vp-parent'] })
  })

  it('sells a validly linked child at its own price, reading the parents in one query', async () => {
    table([parent(), child('vp-c1', 7.3), child('vp-c2', 8.4)])
    const r = await recomputeOrderPricing({ items: [{ id: 'vp-c1', quantity: 2, price: 0.01 }, { id: 'vp-c2', quantity: 1 }], deliveryMethod: 'pickup', userBonusBalance: null })
    expect(r.items.map((item) => [item.id, item.price])).toEqual([['vp-c1', 7.3], ['vp-c2', 8.4]])
    expect(r.subtotal).toBeCloseTo(23, 10)
    expect(productFindManyMock).toHaveBeenCalledTimes(2)
    expect(productFindManyMock).toHaveBeenLastCalledWith({
      where: { id: { in: ['vp-parent'] } },
      select: { id: true, isActive: true, isDeleted: true, technicalSpecs: true },
    })
  })

  it.each([
    ['the parent is inactive', [parent({ isActive: false })]],
    ['the parent is deleted', [parent({ isDeleted: true })]],
    ['the parent row is missing', []],
    ['the parent no longer lists the child', [parent({ technicalSpecs: { __variantGroupsJson: linkedGroups(['vp-c2']) } })]],
    ['the parent has malformed variant JSON', [parent({ technicalSpecs: { __variantGroupsJson: '{not json' } })]],
  ])('rejects a marked child when %s', async (_case, parents) => {
    table([...parents, child('vp-c1', 7.3)])
    await expect(order('vp-c1')).rejects.toMatchObject({ name: 'ProductUnavailableError', items: ['vp-c1'] })
  })

  it('rejects a child that carries the mark of another parent', async () => {
    table([parent(), parent({ id: 'vp-other', technicalSpecs: { __variantGroupsJson: linkedGroups(['vp-c9']) } }), child('vp-c1', 7.3, { technicalSpecs: { __variantParentId: 'vp-other' } })])
    await expect(order('vp-c1')).rejects.toMatchObject({ name: 'ProductUnavailableError', items: ['vp-c1'] })
  })

  it('treats a product listed by a parent but without its own mark as an ordinary product', async () => {
    // Children are recognised by their own mark only; without it nothing hides or blocks the product.
    table([parent(), child('vp-c1', 7.3, { technicalSpecs: { 'Объём': '60 мл' } })])
    const r = await order('vp-c1')
    expect(r.items[0]).toMatchObject({ id: 'vp-c1', price: 7.3 })
    expect(productFindManyMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the existing purchasability checks for a validly linked child', async () => {
    table([parent(), child('vp-c1', 7.3, { isActive: false })])
    await expect(order('vp-c1')).rejects.toBeInstanceOf(ProductUnavailableError)
    table([parent(), child('vp-c1', 7.3, { externalId: 'SYN-1', erpPriceMissing: true })])
    await expect(order('vp-c1')).rejects.toBeInstanceOf(ProductUnavailableError)
  })

  it('sells a product with optional text options without a choice, with no parent lookup', async () => {
    table([{ ...base, id: 'legacy', price: 25, isActive: true, isDeleted: false, technicalSpecs: {
      __variantGroupsJson: JSON.stringify([{ name: 'Size', required: false, options: [{ value: '500ml', priceAdjustment: -5 }, { value: '1000ml' }] }]),
    } }])
    const r = await order('legacy')
    expect(r.items[0]).toMatchObject({ id: 'legacy', price: 25, fromCatalog: true })
    expect(productFindManyMock).toHaveBeenCalledTimes(1)
  })

  it('tolerates non-object technicalSpecs from the DB', async () => {
    table([{ ...base, id: 'odd', price: 4, isActive: true, isDeleted: false, technicalSpecs: ['x'] as never }])
    const r = await order('odd')
    expect(r.items[0]).toMatchObject({ id: 'odd', price: 4 })
  })
})

describe('surcharge of a text variant option', () => {
  const SPECS = { __variantGroupsJson: JSON.stringify([
    { name: 'Size', required: true, options: [{ value: 'M' }, { value: 'L', priceAdjustment: 7 }, { value: 'S', priceAdjustment: -5.5 }] },
    { name: 'Base', required: false, options: [{ value: 'Steel', priceAdjustment: 2.25 }] },
  ]) }
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'text', price: 20, oldPrice: null, brand: 'Synthetic', category: 'hair', bulkPricingTiers: null, bonusRate: null,
    isActive: true, isDeleted: false, externalId: null, erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null,
    technicalSpecs: SPECS, ...over,
  })
  const line = (quantity: number, ...selected: Array<[string, string]>) => ({
    id: 'text', quantity, variantKey: buildVariantKey(selected.map(([groupName, value]) => ({ groupName, value }))),
  })
  const order = (items: Array<ReturnType<typeof line>>, promoCode?: string) =>
    recomputeOrderPricing({ items, promoCode, deliveryMethod: 'pickup', userBonusBalance: null })

  beforeEach(() => {
    productFindManyMock.mockResolvedValue([row()])
    promoCodeFindFirstMock.mockResolvedValue(null)
    keyValueSettingFindUniqueMock.mockResolvedValue(null)
  })

  it.each([
    ['a surcharge', [['Size', 'L']], 27],
    ['a reduction', [['Size', 'S']], 14.5],
    ['options of two groups', [['Size', 'L'], ['Base', 'Steel']], 29.25],
    ['an option without one', [['Size', 'M']], 20],
  ] as Array<[string, Array<[string, string]>, number]>)('charges the price shown in the shop for %s', async (_, selected, price) => {
    const result = await order([line(2, ...selected)])
    expect(result.items[0].price).toBe(price)
    expect(result).toMatchObject({ subtotal: price * 2, total: price * 2 })
  })

  it('prices two variants of one product separately', async () => {
    const result = await order([line(1, ['Size', 'L']), line(1, ['Size', 'S'])])
    expect(result.items.map((item) => item.price)).toEqual([27, 14.5])
  })

  it.each([
    ['nothing is chosen in a required group', [['Base', 'Steel']]],
    ['nothing is chosen at all', []],
    ['the option does not exist', [['Size', 'XXL']]],
    ['a group is chosen twice', [['Size', 'L'], ['Size', 'S']]],
  ] as Array<[string, Array<[string, string]>]>)('refuses the order when %s', async (_, selected) => {
    await expect(order([line(1, ...selected)])).rejects.toMatchObject({ name: 'InvalidVariantSelectionError', items: ['text'] })
  })

  it('refuses a key that no cart makes', async () => {
    await expect(order([{ id: 'text', quantity: 1, variantKey: 'text::Size=L' }])).rejects.toBeInstanceOf(InvalidVariantSelectionError)
  })

  it('refuses a reduction that makes the product free, and never shows a negative price', async () => {
    productFindManyMock.mockResolvedValue([row({ price: 5 })])
    await expect(order([line(1, ['Size', 'S'])])).rejects.toBeInstanceOf(InvalidVariantSelectionError)
    expect((await resolveLineItems([line(1, ['Size', 'S'])]))[0].price).toBeGreaterThanOrEqual(0)
  })

  it('keeps the bulk tier in place of the price and its surcharge', async () => {
    productFindManyMock.mockResolvedValue([row({ bulkPricingTiers: [{ quantity: 10, pricePerUnit: 15 }] })])
    expect((await order([line(9, ['Size', 'L'])])).items[0].price).toBe(27)
    expect((await order([line(10, ['Size', 'L'])])).items[0].price).toBe(15)
  })

  it.each([['L', 27, 32], ['S', 14.5, 19.5], ['M', 20, 25]])('moves the old price with option %s, so the product stays on sale', async (value, price, oldPrice) => {
    productFindManyMock.mockResolvedValue([row({ oldPrice: 25 })])
    expect((await resolveLineItems([line(1, ['Size', value])]))[0]).toMatchObject({ price, oldPrice })
  })

  it('leaves goods on sale out of a promo code that excludes them, with or without a surcharge', async () => {
    productFindManyMock.mockResolvedValue([row({ oldPrice: 25 })])
    promoCodeFindFirstMock.mockResolvedValue({ id: 'p', code: 'SALE', discount: 10, active: true, minOrder: 0, minEligibleAmount: 0, maxUses: null, usedCount: 0, excludeSaleItems: true })
    expect(await order([line(1, ['Size', 'L'])], 'SALE')).toMatchObject({ discount: 0, total: 27 })
  })

  it('takes a promo code from the price with the surcharge', async () => {
    promoCodeFindFirstMock.mockResolvedValue({ id: 'p', code: 'SALE', discount: 10, active: true, minOrder: 25, minEligibleAmount: 0, maxUses: null, usedCount: 0 })
    expect(await order([line(1, ['Size', 'L'])], 'SALE')).toMatchObject({ discount: 2.7, total: 24.3, promoApplied: true })
  })

  it('gives the cheapest configured unit away in a buy X get Y campaign', async () => {
    vi.stubEnv('BUY_X_GET_Y_ENABLED', 'true')
    try {
      keyValueSettingFindUniqueMock.mockImplementation(async ({ where }: { where: { key: string } }) => (where.key === 'promo-campaigns' ? { value: [{
        id: 'gift', name: '2+1', description: '', type: 'buy_x_get_y', active: true, startDate: '2020-01-01', endDate: '2099-12-31', discountPercent: 0,
        targetCategories: [], targetSubcategories: [], targetBrands: ['Synthetic'], targetBrandLineIds: [], productIds: [], excludedProductIds: [],
        minOrderAmount: 0, giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, createdAt: '', updatedAt: '',
      }] } : null))
      expect(await order([line(2, ['Size', 'L']), line(1, ['Size', 'S'])])).toMatchObject({ subtotal: 68.5, discount: 14.5, total: 54 })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('takes a percent campaign from the price with the surcharge', async () => {
    keyValueSettingFindUniqueMock.mockImplementation(async ({ where }: { where: { key: string } }) => (where.key === 'promo-campaigns' ? { value: [{
      id: 'ten', name: 'Sale', description: '', type: 'discount', active: true, startDate: '2020-01-01', endDate: '', discountPercent: 10,
      targetCategories: [], targetSubcategories: [], targetBrands: ['Synthetic'], minOrderAmount: 0, createdAt: '', updatedAt: '',
    }] } : null))
    expect(await order([line(1, ['Size', 'L'])])).toMatchObject({ subtotal: 27, discount: 2.7, total: 24.3 })
  })
})
