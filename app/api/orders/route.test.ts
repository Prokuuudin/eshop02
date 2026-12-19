import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { assertGrinsCheckoutOpen, CheckoutMaintenanceError } from '@/lib/grins-import-maintenance'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({
  prisma: { $queryRawUnsafe: vi.fn().mockRejectedValue(new Error('Unexpected DB access in orders API unit test')) },
}))

vi.mock('@/lib/shipping-settings-server', async () => {
  const { DEFAULT_COMMERCE_SETTINGS } = await import('@/lib/commerce-settings')
  return { getShippingSettings: vi.fn(async () => structuredClone(DEFAULT_COMMERCE_SETTINGS)) }
})
// Test-only Riga service area (the real list is not approved yet): the default valid order uses
// the shop's own courier, which is offered only inside this area.
function rigaCourierSettings() {
  const settings = structuredClone(DEFAULT_COMMERCE_SETTINGS)
  settings.delivery.courier_riga.enabled = true
  settings.delivery.courier_riga.status = 'ready'
  settings.delivery.courier_riga.serviceAreaCities = ['Riga']
  return settings
}
vi.mock('@/lib/mailer', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/server-auth', () => ({ getServerUser: vi.fn() }))
vi.mock('@/lib/orders-data-store', () => ({
  createServerOrder: vi.fn(),
  updateServerOrderPayment: vi.fn(),
  releaseExpiredStockReservations: vi.fn(),
  InsufficientStockError: class InsufficientStockError extends Error {},
  InsufficientBonusPointsError: class InsufficientBonusPointsError extends Error {},
  PromoCodeUsageLimitError: class PromoCodeUsageLimitError extends Error {},
  ExistingCheckoutOrderError: class ExistingCheckoutOrderError extends Error {
    constructor(public readonly order: { id: string }) { super('existing checkout') }
  },
}))
vi.mock('@/lib/paysera', () => ({ createPayseraPaymentForOrder: vi.fn() }))
vi.mock('@/lib/order-admin-notification-outbox', () => ({
  setAdminOrderNotificationPaymentStatusOverride: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/order-admin-notification-dispatch', () => ({ scheduleImmediateAdminOrderNotification: vi.fn() }))
vi.mock('@/lib/paypal', () => ({ createPaypalPaymentForOrder: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(), gcRateLimitStore: vi.fn() }))
vi.mock('@/lib/email-templates-server-store', () => ({ getTemplates: vi.fn() }))
vi.mock('@/lib/server-pricing', () => ({
  recomputeOrderPricing: vi.fn(),
  InvalidVariantSelectionError: class InvalidVariantSelectionError extends Error { constructor(public readonly items: string[]) { super(`Invalid variant selection: ${items.join(', ')}`) } },
  ProductUnavailableError: class ProductUnavailableError extends Error {
    constructor(public readonly items: string[]) { super('unavailable') }
  },
}))
vi.mock('@/lib/locale-config-server-store', () => ({
  getLocaleConfig: vi.fn(),
}))

import { sendEmail } from '@/lib/mailer'
import { getServerUser } from '@/lib/server-auth'
import { createServerOrder, ExistingCheckoutOrderError, updateServerOrderPayment } from '@/lib/orders-data-store'
import { releaseExpiredStockReservations } from '@/lib/orders-data-store'
import { createPayseraPaymentForOrder } from '@/lib/paysera'
import { setAdminOrderNotificationPaymentStatusOverride } from '@/lib/order-admin-notification-outbox'
import { scheduleImmediateAdminOrderNotification } from '@/lib/order-admin-notification-dispatch'
import { createPaypalPaymentForOrder } from '@/lib/paypal'
import { checkRateLimit } from '@/lib/rate-limit'
import { getTemplates } from '@/lib/email-templates-server-store'
import { InvalidVariantSelectionError, ProductUnavailableError, recomputeOrderPricing } from '@/lib/server-pricing'
import { getLocaleConfig } from '@/lib/locale-config-server-store'
import { getShippingSettings } from '@/lib/shipping-settings-server'
import { DEFAULT_COMMERCE_SETTINGS } from '@/lib/commerce-settings'
import { getDeliveryLocations } from '@/lib/delivery-locations'
import { buildVariantKey } from '@/lib/product-variants'
import { POST } from './route'



const VALID_ORDER = {
  country: 'LV',
  id: 'ORD-001',
  createdAt: '2026-06-16T10:00:00.000Z',
  firstName: 'Ivan',
  lastName: 'Petrov',
  email: 'ivan@example.com',
  phone: '+37126000000',
  address: 'Riga st 1',
  city: 'Riga',
  postalCode: '1001',
  legalDetails: { customerType: 'individual' },
  deliveryMethod: 'courier_riga',
  paymentMethod: 'bank',
  items: [
    { id: 'p1', title: 'Shampoo Pro', brand: 'Brand', image: '', category: 'hair', price: 25, rating: 5, stock: 10, quantity: 2 },
  ],
  subtotal: 50,
  discount: 0,
  tax: 9,
  delivery: 5,
  total: 64,
  promoCode: undefined,
  language: 'ru',
}

// What the DB holds for p1 — the only source the persisted line snapshot may come from.
const DB_PRODUCT_P1 = {
  id: 'p1',
  title: 'Shampoo Pro 1000ml',
  brand: 'Real Brand',
  image: '/real/p1.jpg',
  category: 'hair',
  rating: 4,
  stock: 10,
  sku: 'REAL-P1',
  technicalSpecs: {
    __variantGroupsJson: JSON.stringify([
      { name: 'Size', required: false, options: [{ value: '500ml', priceAdjustment: -5 }, { value: '1000ml' }] },
    ]),
  },
}
// Orders are authenticated-only; the default caller is a plain B2B customer.
const CUSTOMER = { id: 'u1', email: 'ivan@example.com', platformRole: 'customer' }
const dbProducts = vi.fn(async () => [DB_PRODUCT_P1])
const fakeTx = { product: { findMany: dbProducts } }

function makeRequest(order: Record<string, unknown> = VALID_ORDER, idempotencyKey?: string): NextRequest {
  return new NextRequest('http://localhost/api/orders', {
    method: 'POST',
    body: JSON.stringify({ order }),
    headers: { 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
  })
}

describe('POST /api/orders — admin notification', () => {
it('rejects a released idempotent checkout instead of clearing the customer cart with success', async () => {
  vi.mocked(createServerOrder).mockRejectedValueOnce(new ExistingCheckoutOrderError({ id: '1001', stockReservationStatus: 'released' } as never))
  vi.mocked(getServerUser).mockResolvedValue(CUSTOMER as never)
  vi.mocked(checkRateLimit).mockResolvedValue({ limited: false, remaining: 2, resetAt: Date.now() + 60_000 })
  const response = await POST(makeRequest(VALID_ORDER, 'released-checkout-123'))
  expect(response.status).toBe(409)
  expect(await response.json()).toEqual({ error: 'stock_reservation_expired' })
})
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    // Existing Paysera cases describe the enabled gateway; the switched-off cases override this.
    vi.stubEnv('PAYSERA_CHECKOUT_ENABLED', 'true')
    dbProducts.mockImplementation(async () => [DB_PRODUCT_P1])
    vi.mocked(getShippingSettings).mockResolvedValue(rigaCourierSettings())
    vi.mocked(getServerUser).mockResolvedValue(CUSTOMER as never)
    // Server assigns the canonical id — echo the payload back under a generated id
    vi.mocked(createServerOrder).mockImplementation(async (order, prepare) => ({
      ...((prepare ? await prepare(fakeTx as never, null) : order) as object),
      id: '1001',
    }) as never)
    vi.mocked(getTemplates).mockResolvedValue([])
    vi.mocked(recomputeOrderPricing).mockResolvedValue({
      items: [{ id: 'p1', price: 25, quantity: 2, bonusRate: 0, fromCatalog: true }],
      subtotal: 50,
      discount: 0,
      tax: 9,
      delivery: 5,
      bonusSpent: 0,
      bonusEarned: 0,
      total: 64,
      promoApplied: false,
    })
    vi.mocked(sendEmail).mockResolvedValue(undefined)
    vi.mocked(releaseExpiredStockReservations).mockResolvedValue(0)
    vi.mocked(checkRateLimit).mockResolvedValue({ limited: false, remaining: 2, resetAt: Date.now() + 60_000 })
    vi.mocked(getLocaleConfig).mockResolvedValue({
      defaultLanguage: 'ru',
      dateFormat: 'DD.MM.YYYY',
      timezone: 'Europe/Riga',
      priceFormat: 'symbol_before',
    })
    process.env.CONTACT_TO = 'admin@shop.com'
  })

  it('persists the server second-item split and charges Paysera exactly the order total', async () => {
    vi.mocked(recomputeOrderPricing).mockResolvedValue({
      items: [{ id: 'p1', price: 25, quantity: 2, bonusRate: 0, fromCatalog: true }],
      subtotal: 50,
      discount: 12.5,
      tax: 6.51,
      delivery: 5,
      bonusSpent: 0,
      bonusEarned: 0,
      total: 42.5,
      promoApplied: false,
      campaignApplied: true,
      campaignName: 'Brand 2nd',
      lineDiscounts: [{ index: 0, campaignId: 'brand-2nd', discountedUnits: 1, discount: 12.5 }],
    })
    vi.mocked(createPayseraPaymentForOrder).mockResolvedValue({ payseraOrderId: 'pay-1', paymentUrl: 'https://bank.paysera.com/pay/1' })
    // Client-side totals and line discounts are ignored.
    const tampered = {
      ...VALID_ORDER, paymentMethod: 'paysera', discount: 49, total: 1,
      items: [{ ...VALID_ORDER.items[0], promotionDiscount: 49, promotionId: 'forged' }],
    }
    const res = await POST(makeRequest(tampered))
    expect(res.status).toBe(200)
    const charged = vi.mocked(createPayseraPaymentForOrder).mock.calls[0][0] as unknown as { total: number; discount: number; items: unknown[] }
    expect(charged).toMatchObject({ discount: 12.5, total: 42.5 })
    expect(charged.items).toEqual([expect.objectContaining({ promotionDiscount: 12.5, promotionDiscountedUnits: 1, promotionId: 'brand-2nd' })])
  })

  const giftPricing = {
    items: [{ id: 'p1', price: 25, quantity: 3, bonusRate: 0, fromCatalog: true }, { id: 'p1', price: 25, quantity: 1, bonusRate: 0, fromCatalog: true }],
    subtotal: 100, discount: 25, tax: 13.02, delivery: 0, bonusSpent: 0, bonusEarned: 0, total: 75, promoApplied: false, campaignApplied: true, campaignName: '2+1',
    lineDiscounts: [{ index: 0, campaignId: 'g', discountedUnits: 1, discount: 25 }],
    giftRules: [0, 1].map((index) => ({ index, rules: [{ campaignId: 'g', giftMechanic: 'cheapest' as const, buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }] })),
  }

  it('returns a controlled error when a campaign quote is too complex', async () => {
    const { PricingComplexityError } = await import('@/lib/cart-limits')
    vi.mocked(recomputeOrderPricing).mockRejectedValueOnce(new PricingComplexityError())
    const response = await POST(makeRequest(VALID_ORDER))
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ error: 'pricing_too_complex' })
    expect(scheduleImmediateAdminOrderNotification).not.toHaveBeenCalled()
  })

  it('rejects duplicate configurations and excessive total quantity before pricing', async () => {
    for (const items of [[{ id: 'p1', quantity: 1 }, { id: 'p1', quantity: 2 }],
      Array.from({ length: 11 }, (_, i) => ({ id: `p${i}`, quantity: i === 10 ? 1 : 1000 }))]) {
      const res = await POST(makeRequest({ ...VALID_ORDER, items }))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'invalid_items' })
    }
    expect(recomputeOrderPricing).not.toHaveBeenCalled()
  })

  it('stores the gift units and the rule of every participating line', async () => {
    vi.mocked(recomputeOrderPricing).mockResolvedValue(giftPricing)
    const res = await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'p1', quantity: 3 }, { id: 'p1', quantity: 1, selectedVariants: [{ groupName: 'Size', value: '1000ml' }] }] }))
    expect(res.status).toBe(200)
    const items = (await res.json()).order.items
    expect(items[0]).toMatchObject({ price: 25, promotionDiscount: 25, promotionDiscountedUnits: 1, promotionId: 'g', promotionRules: giftPricing.giftRules[0].rules })
    expect(items[1]).toMatchObject({ promotionRules: giftPricing.giftRules[1].rules })
    expect(items[1]).not.toHaveProperty('promotionDiscount')
  })

  it('asks the customer to confirm when the total they saw is no longer the price', async () => {
    vi.mocked(recomputeOrderPricing).mockResolvedValue(giftPricing)
    const res = await POST(makeRequest({ ...VALID_ORDER, expectedTotal: 50 }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'order_total_changed', total: 75, discount: 25 })
    expect(scheduleImmediateAdminOrderNotification).not.toHaveBeenCalled()
    expect((await POST(makeRequest({ ...VALID_ORDER, expectedTotal: 75.004 }))).status).toBe(200)
    expect((await POST(makeRequest(VALID_ORDER))).status).toBe(200)
    expect((await POST(makeRequest({ ...VALID_ORDER, expectedTotal: '75' }))).status).toBe(400)
  })

  it('rejects unsupported countries before creating an order', async () => {
    expect((await POST(makeRequest({ ...VALID_ORDER, country: 'DE' }))).status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })
  it('rejects disabled delivery methods', async () => {
    const settings = structuredClone(DEFAULT_COMMERCE_SETTINGS)
    settings.delivery.omniva.enabled = false
    vi.mocked(getShippingSettings).mockResolvedValue(settings)
    expect((await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'post' }))).status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })
  it('rejects a Latvia-wide or legacy courier and the Riga courier outside its area — direct API calls cannot bypass it', async () => {
    for (const order of [
      { ...VALID_ORDER, deliveryMethod: 'courier_latvia' },
      { ...VALID_ORDER, deliveryMethod: 'courier' },
      { ...VALID_ORDER, deliveryMethod: 'courier_riga', city: 'Jelgava' },
      { ...VALID_ORDER, deliveryMethod: 'courier_riga', country: 'LT' },
    ]) {
      const response = await POST(makeRequest(order))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'delivery_unavailable' })
    }
    vi.mocked(getShippingSettings).mockResolvedValue(structuredClone(DEFAULT_COMMERCE_SETTINGS))
    const unapproved = await POST(makeRequest(VALID_ORDER))
    expect(unapproved.status).toBe(400)
    expect(await unapproved.json()).toEqual({ error: 'delivery_unavailable' })
    expect(createServerOrder).not.toHaveBeenCalled()
  })
  it('passes the selected country to authoritative pricing', async () => {
    const terminal = getDeliveryLocations('unisend', 'LT')[0]
    expect((await POST(makeRequest({ ...VALID_ORDER, country: 'LT', deliveryMethod: 'unisend', deliveryLocationId: terminal.id }))).status).toBe(200)
    expect(recomputeOrderPricing).toHaveBeenCalledWith(expect.objectContaining({ country: 'LT' }), expect.anything())
  })

  it('requires a locker from the correct carrier and country', async () => {
    const venipak = getDeliveryLocations('venipak', 'LV')[0]
    for (const order of [
      { ...VALID_ORDER, deliveryMethod: 'unisend' },
      { ...VALID_ORDER, deliveryMethod: 'unisend', deliveryLocationId: venipak.id },
      { ...VALID_ORDER, deliveryMethod: 'unisend', country: 'LV', deliveryLocationId: '0023' },
    ]) expect((await POST(makeRequest(order))).status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })
  it('validates Omniva locations server-side and rejects forged or foreign ids', async () => {
    const lv = getDeliveryLocations('post', 'LV')[0]
    const ee = getDeliveryLocations('post', 'EE')[0]
    expect((await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'post' }))).status).toBe(400)
    expect((await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'post', country: 'LV', deliveryLocationId: ee.id }))).status).toBe(400)
    const response = await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'post', country: 'LV', deliveryLocationId: lv.id, deliveryLocation: { id: lv.id, address: 'forged' } }))
    expect(response.status).toBe(200)
    expect((await response.json()).deliveryLocation).toEqual(lv)
  })
  it('requires a valid store for pickup orders', async () => {
    for (const pickupStoreId of [undefined, 'unknown-store']) {
      const response = await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'pickup', pickupStoreId }))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_pickup_store' })
    }
    expect(createServerOrder).not.toHaveBeenCalled()
  })
  it('stores pickup id and allows pickup and lockers without a home address', async () => {
    expect((await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'pickup', pickupStoreId: 'imanta', address: '', city: '', postalCode: '' }))).status).toBe(200)
    expect(createServerOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({ pickupStoreId: 'imanta' }),
      expect.any(Function),
      expect.objectContaining({ notificationSource: 'checkout' }),
    )
    const terminal = getDeliveryLocations('unisend', 'LV')[0]
    expect((await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'unisend', deliveryLocationId: terminal.id, address: '', city: '', postalCode: '' }))).status).toBe(200)
  })
  it('rejects courier without address, city or postal code', async () => {
    expect((await POST(makeRequest({ ...VALID_ORDER, address: '', city: '', postalCode: '' }))).status).toBe(400)
  })
  it('allows cash only for pickup from the Rencēnu office', async () => {
    for (const order of [
      { ...VALID_ORDER, paymentMethod: 'cash' },
      { ...VALID_ORDER, deliveryMethod: 'pickup', pickupStoreId: 'imanta', paymentMethod: 'cash' },
    ]) {
      const response = await POST(makeRequest(order))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'cash_payment_unavailable' })
    }
    const response = await POST(makeRequest({
      ...VALID_ORDER,
      deliveryMethod: 'pickup',
      pickupStoreId: 'riga-office',
      paymentMethod: 'cash',
    }))
    expect(response.status).toBe(200)
  })
  it('stores an authoritative terminal snapshot instead of client-supplied address metadata', async () => {
    const terminal = getDeliveryLocations('unisend', 'LV')[0]
    const response = await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'unisend', deliveryLocationId: terminal.id, deliveryLocation: { id: terminal.id, address: 'FORGED ADDRESS' } }))
    expect(response.status).toBe(200)
    expect((await response.json()).deliveryLocation).toEqual(terminal)
    expect(createServerOrder).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryLocation: terminal }),
      expect.any(Function),
      expect.objectContaining({ notificationSource: 'checkout' }),
    )
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalledWith(VALID_ORDER.email, expect.any(String), expect.stringContaining(`ID: ${terminal.id}`)))
  })

  it('passes checkout metadata for the transactional admin notification', async () => {
    const res = await POST(makeRequest())
    expect(res.status).toBe(200)
    expect(createServerOrder).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(Function),
      expect.objectContaining({
        notificationSource: 'checkout',
        notificationCorrelationId: expect.any(String),
      }),
    )
    expect(vi.mocked(sendEmail).mock.calls.some(([to]) => to === 'admin@shop.com')).toBe(false)
  })

  it('F: rejects a stale-cart product without a valid B2B price with 409 and sends no email', async () => {
    vi.mocked(recomputeOrderPricing).mockRejectedValue(new ProductUnavailableError(['p1']))
    const res = await POST(makeRequest())
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'product_unavailable', items: ['p1'] })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('ignores the client-supplied id and returns the server-generated orderId', async () => {
    const res = await POST(makeRequest())
    expect(res.status).toBe(200)

    const json = (await res.json()) as { orderId?: string }
    expect(json.orderId).toBe('1001')

    // The persisted payload must not carry the client id — the server generates it
    const persisted = vi.mocked(createServerOrder).mock.calls[0][0] as Record<string, unknown>
    expect(persisted.id).toBeUndefined()
  })

  it('scopes and hashes an idempotency key before persistence', async () => {
    const res = await POST(makeRequest(VALID_ORDER, 'checkout-ORD-001'))
    expect(res.status).toBe(200)
    const persisted = vi.mocked(createServerOrder).mock.calls[0][0]
    expect(persisted.checkoutKey).toMatch(/^[a-f0-9]{64}$/)
    expect(persisted.checkoutKey).not.toContain('ORD-001')
  })

  it('returns the existing order for a concurrent duplicate without sending emails', async () => {
    vi.mocked(createServerOrder).mockRejectedValue(new ExistingCheckoutOrderError({ id: '1001' } as never))
    const res = await POST(makeRequest(VALID_ORDER, 'checkout-ORD-001'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, orderId: '1001', idempotent: true })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('mints a fresh Paysera payment link on a duplicate resubmit of an unpaid paysera order', async () => {
    vi.mocked(createServerOrder).mockRejectedValue(new ExistingCheckoutOrderError({
      id: '1001', paymentMethod: 'paysera', paymentStatus: 'unpaid', total: 64, language: 'ru',
    } as never))
    vi.mocked(createPayseraPaymentForOrder).mockResolvedValue({ payseraOrderId: 'pay-2', paymentUrl: 'https://bank.paysera.com/pay/2' })

    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paysera' }, 'checkout-ORD-001'))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      success: true, orderId: '1001', idempotent: true, paymentUrl: 'https://bank.paysera.com/pay/2',
    })
  })

  it('does not mint a new payment link for a duplicate resubmit of an already-paid paysera order', async () => {
    vi.mocked(createServerOrder).mockRejectedValue(new ExistingCheckoutOrderError({
      id: '1001', paymentMethod: 'paysera', paymentStatus: 'paid', total: 64, language: 'ru',
    } as never))

    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paysera' }, 'checkout-ORD-001'))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, orderId: '1001', idempotent: true })
    expect(createPayseraPaymentForOrder).not.toHaveBeenCalled()
  })

  it('falls back to a plain idempotent response when re-minting the payment link fails', async () => {
    vi.mocked(createServerOrder).mockRejectedValue(new ExistingCheckoutOrderError({
      id: '1001', paymentMethod: 'paysera', paymentStatus: 'unpaid', total: 64, language: 'ru',
    } as never))
    vi.mocked(createPayseraPaymentForOrder).mockRejectedValue(new Error('gateway down'))

    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paysera' }, 'checkout-ORD-001'))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, orderId: '1001', idempotent: true })
  })

  it('does not send admin email when CONTACT_TO is not set', async () => {
    delete process.env.CONTACT_TO
    await POST(makeRequest())
    // Customer email still fires — wait for it so we're not racing
    await vi.waitFor(() => expect(vi.mocked(sendEmail).mock.calls.length).toBeGreaterThanOrEqual(1))
    const adminCall = vi.mocked(sendEmail).mock.calls.find(([to]) => to === 'admin@shop.com')
    expect(adminCall).toBeUndefined()
  })

  it('ignores a client-supplied creation date in the persisted order used by the outbox', async () => {
    vi.mocked(getLocaleConfig).mockResolvedValue({
      defaultLanguage: 'ru',
      dateFormat: 'YYYY-MM-DD',
      timezone: 'Europe/Riga',
      priceFormat: 'symbol_before',
    })

    await POST(makeRequest({ ...VALID_ORDER, createdAt: '2026-06-16T10:00:00.000Z' }))
    const persisted = vi.mocked(createServerOrder).mock.calls[0][0]
    expect(persisted.createdAt).not.toBe('2026-06-16T10:00:00.000Z')
  })

  it('accepts the bank-transfer option offered by checkout', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'bank' }))

    expect(res.status).toBe(200)
    expect(createServerOrder).toHaveBeenCalledOnce()
    // The admin e-mail is dispatched after the response; the outbox row is the guarantee.
    expect(scheduleImmediateAdminOrderNotification).toHaveBeenCalledOnce()
    expect(vi.mocked(scheduleImmediateAdminOrderNotification).mock.calls[0][0]).toBe('1001')
  })

  it('rejects PayPal while it is unavailable to customers', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paypal' }))

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'payment_method_unavailable' })
    expect(createServerOrder).not.toHaveBeenCalled()
    expect(createPaypalPaymentForOrder).not.toHaveBeenCalled()
    expect(scheduleImmediateAdminOrderNotification).not.toHaveBeenCalled()
  })

  it('rejects online card payment — card is office-only, never an online checkout method', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'card' }))

    expect(res.status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('rate-limits a customer by IP, normalized email and session before reserving stock', async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ limited: true, remaining: 0, resetAt: Date.now() + 60_000 })
    const res = await POST(makeRequest({ ...VALID_ORDER, email: ' Buyer@Example.com ' }))
    expect(res.status).toBe(429)
    expect(checkRateLimit).toHaveBeenCalledWith('order-create:email:buyer@example.com', expect.any(Object))
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('rejects a guest (incl. forced-password-change / MFA-pending sessions) before pricing, persistence or email', async () => {
    // getServerUser resolves to null for anonymous callers and for restricted sessions alike.
    vi.mocked(getServerUser).mockResolvedValue(null)
    const res = await POST(makeRequest())
    expect(res.status).toBe(401)
    const body = await res.json()
    expect(body).toEqual({ error: 'unauthorized' })
    expect(body).not.toHaveProperty('order')
    expect(checkRateLimit).not.toHaveBeenCalled()
    expect(recomputeOrderPricing).not.toHaveBeenCalled()
    expect(createServerOrder).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it.each([
    ['viewer', 'viewer'],
    ['manager', 'manager'],
    ['a company member without a team role', null],
  ])('rejects a company %s with 403 before pricing, persistence or email', async (_label, teamRole) => {
    vi.mocked(getServerUser).mockResolvedValue({ ...CUSTOMER, companyId: 'c1', teamRole } as never)
    const res = await POST(makeRequest(VALID_ORDER, 'role-check-0001'))
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body).toEqual({ error: 'forbidden_role' })
    expect(body).not.toHaveProperty('order')
    expect(checkRateLimit).not.toHaveBeenCalled()
    expect(recomputeOrderPricing).not.toHaveBeenCalled()
    expect(createServerOrder).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it.each([
    ['company buyer', { companyId: 'c1', teamRole: 'buyer' }],
    ['company admin', { companyId: 'c1', teamRole: 'admin' }],
    ['individual customer without a company', { companyId: undefined, teamRole: undefined }],
  ])('lets a %s place an order', async (_label, role) => {
    vi.mocked(getServerUser).mockResolvedValue({ ...CUSTOMER, ...role } as never)
    const res = await POST(makeRequest())
    expect(res.status).toBe(200)
    expect(createServerOrder).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createServerOrder).mock.calls[0][0]).toMatchObject({ userId: 'u1', companyId: role.companyId })
  })

  it('binds the order to the authenticated customer and company', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ ...CUSTOMER, companyId: 'c1', teamRole: 'buyer' } as never)
    const res = await POST(makeRequest())
    expect(res.status).toBe(200)
    const persisted = vi.mocked(createServerOrder).mock.calls[0][0]
    expect(persisted).toMatchObject({ userId: 'u1', companyId: 'c1', stockReservationStatus: 'committed' })
    expect(recomputeOrderPricing).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1' }), expect.anything())
  })

  it('rejects oversized contact fields and item lists before DB work', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, firstName: 'x'.repeat(101) }))
    expect(res.status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('trims and persists the optional customer comment with the order', async () => {
    const res = await POST(makeRequest({
      ...VALID_ORDER,
      customerComment: '  Call before delivery.\nUse the side entrance.  ',
    }))

    expect(res.status).toBe(200)
    expect(vi.mocked(createServerOrder).mock.calls[0][0].customerComment)
      .toBe('Call before delivery.\nUse the side entrance.')
  })

  it('stores an empty customer comment as no value', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, customerComment: '   \n  ' }))

    expect(res.status).toBe(200)
    expect(vi.mocked(createServerOrder).mock.calls[0][0].customerComment).toBeUndefined()
  })

  it('rejects an oversized customer comment before DB work', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, customerComment: 'x'.repeat(2001) }))

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'customer_comment_too_long' })
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('accepts an individual order with no personal code at all — the invoice code is optional', async () => {
    const { legalDetails: omitted, ...orderWithoutLegalDetails } = VALID_ORDER
    void omitted
    const res = await POST(makeRequest(orderWithoutLegalDetails))
    expect(res.status).toBe(200)
    expect(createServerOrder).toHaveBeenCalledOnce()
  })

  it('never persists a personal code even if a client sends one — only invoicePersonalCode is accepted', async () => {
    const res = await POST(makeRequest({
      ...VALID_ORDER,
      legalDetails: { customerType: 'individual', personalCode: '010101-12345' },
    }))
    expect(res.status).toBe(200)
    const persisted = vi.mocked(createServerOrder).mock.calls[0][0] as { legalDetails?: unknown }
    expect(persisted.legalDetails).toEqual({ customerType: 'individual' })
  })

  it('stores a trimmed customer code only in the invoice details of the matching order', async () => {
    const res = await POST(makeRequest({
      ...VALID_ORDER,
      legalDetails: { customerType: 'individual', invoicePersonalCode: ' 010101-12345 ' },
    }))
    expect(res.status).toBe(200)
    const persisted = vi.mocked(createServerOrder).mock.calls[0][0]
    expect(persisted.legalDetails).toEqual({ customerType: 'individual', invoicePersonalCode: '010101-12345' })
    expect(persisted).not.toHaveProperty('invoicePersonalCode')
  })

  it.each([42, 'x'.repeat(65)])('rejects an invalid invoice-specific code: %s', async (invoicePersonalCode) => {
    const res = await POST(makeRequest({ ...VALID_ORDER, legalDetails: { customerType: 'individual', invoicePersonalCode } }))
    expect(res.status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  const COMPANY_LEGAL_DETAILS = {
    customerType: 'company',
    companyName: 'SIA Test',
    regNumber: '40001234567',
    legalAddress: 'Rencēnu 10A, Rīga, LV-1073',
    bankName: 'Swedbank',
    iban: 'LV80BANK0000435195001',
  }

  it('accepts a company order with required company fields but no VAT number', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, legalDetails: COMPANY_LEGAL_DETAILS }))
    expect(res.status).toBe(200)
    expect(createServerOrder).toHaveBeenCalledOnce()
  })

  it('rejects a company order missing companyName or regNumber', async () => {
    const res = await POST(makeRequest({
      ...VALID_ORDER,
      legalDetails: { ...COMPANY_LEGAL_DETAILS, companyName: '' },
    }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('missing_legal_details')
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('rejects a company order missing legalAddress', async () => {
    const res = await POST(makeRequest({
      ...VALID_ORDER,
      legalDetails: { ...COMPANY_LEGAL_DETAILS, legalAddress: '' },
    }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('missing_legal_details')
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('accepts a 300-character legal address and rejects 301 characters', async () => {
    const accepted = await POST(makeRequest({ ...VALID_ORDER, legalDetails: { ...COMPANY_LEGAL_DETAILS, legalAddress: 'a'.repeat(300) } }))
    expect(accepted.status).not.toBe(400)
    vi.mocked(createServerOrder).mockClear()
    const rejected = await POST(makeRequest({ ...VALID_ORDER, legalDetails: { ...COMPANY_LEGAL_DETAILS, legalAddress: 'a'.repeat(301) } }))
    expect(rejected.status).toBe(400)
    expect((await rejected.json()).error).toBe('field_too_long')
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('accepts a company order without bank name and IBAN', async () => {
    const res = await POST(makeRequest({
      ...VALID_ORDER,
      legalDetails: { ...COMPANY_LEGAL_DETAILS, bankName: '', iban: '' },
    }))
    expect(res.status).toBe(200)
    expect(createServerOrder).toHaveBeenCalledOnce()
  })

  it('accepts a company order without a phone number', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, legalDetails: COMPANY_LEGAL_DETAILS, phone: '' }))
    expect(res.status).toBe(200)
    expect(createServerOrder).toHaveBeenCalledOnce()
  })

  it('still requires a phone number for individual orders', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, phone: '' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('missing_contact_fields')
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('rejects an unrecognized customerType', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, legalDetails: { customerType: 'bogus' } }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_legal_details')
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('escapes customer-controlled names in confirmation email templates', async () => {
    await POST(makeRequest({ ...VALID_ORDER, firstName: '<img src=x onerror=alert(1)>' }))
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalled())
    const customerCall = vi.mocked(sendEmail).mock.calls.find(([to]) => to === VALID_ORDER.email)
    expect(customerCall?.[2]).not.toContain('<img')
    expect(customerCall?.[2]).toContain('&lt;img')
  })

  it('renders distinct customer confirmations for ru, en and lv without recipient-list leakage', async () => {
    delete process.env.CONTACT_TO
    const subjects: string[] = []

    for (const language of ['ru', 'en', 'lv'] as const) {
      const email = `${language}@example.com`
      await POST(makeRequest({ ...VALID_ORDER, language, email }))
      await vi.waitFor(() => expect(vi.mocked(sendEmail).mock.calls.some(([to]) => to === email)).toBe(true))
      const [, subject, html] = vi.mocked(sendEmail).mock.calls.find(([to]) => to === email)!
      subjects.push(subject)
      expect(html).toContain('1001')
      for (const other of ['ru', 'en', 'lv'].filter((candidate) => candidate !== language)) {
        expect(html).not.toContain(`${other}@example.com`)
      }
    }

    expect(new Set(subjects).size).toBe(3)
  })

  // ── B1 regression: the persisted order is built from a server whitelist ──────────────

  /** The order object createServerOrder would persist (prepare step output). */
  async function persistedOrder(): Promise<Record<string, unknown> & { items: Array<Record<string, unknown>> }> {
    return await vi.mocked(createServerOrder).mock.results[0].value
  }

  it('B1: a forged paymentStatus "paid" on a bank order is persisted as unpaid', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'bank', paymentStatus: 'paid' }))
    expect(res.status).toBe(200)
    expect(vi.mocked(createServerOrder).mock.calls[0][0].paymentStatus).toBe('unpaid')
    expect((await persistedOrder()).paymentStatus).toBe('unpaid')
  })

  it('B1: forged paymentSessionId / paymentProvider are not persisted', async () => {
    await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'bank', paymentProvider: 'paysera', paymentSessionId: 'forged-session' }))
    const persisted = await persistedOrder()
    expect(persisted.paymentProvider).toBe('manual')
    expect(persisted.paymentSessionId).toBeUndefined()
  })

  it('B1: the payment provider of a Paysera order is decided by the server', async () => {
    vi.mocked(createPayseraPaymentForOrder).mockResolvedValue({ payseraOrderId: 'pay-1', paymentUrl: 'https://bank.paysera.com/pay/1' })
    await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paysera', paymentProvider: 'paypal', paymentStatus: 'paid', paymentSessionId: 'forged' }))
    const persisted = await persistedOrder()
    expect(persisted).toMatchObject({ paymentMethod: 'paysera', paymentProvider: 'paysera', paymentStatus: 'unpaid' })
    expect(persisted.paymentSessionId).toBeUndefined()
  })

  it('B1: internal and ownership fields from the request body are ignored', async () => {
    await POST(makeRequest({
      ...VALID_ORDER,
      userId: 'someone-else', companyId: 'foreign-company', checkoutKey: 'forged', bonusEarned: 999999,
      stockReservationStatus: 'released', stockReleasedAt: '2026-01-01T00:00:00.000Z', status: 'delivered',
      trackingNumber: 'TRACK', language: 'xx',
    }))
    const persisted = await persistedOrder()
    // Ownership comes from the session, never from the body.
    expect(persisted.userId).toBe('u1')
    expect(persisted.companyId).toBeUndefined()
    expect(persisted.checkoutKey).toBeUndefined()
    // Server-computed forecast (0 in this pricing mock); the forged value is ignored.
    expect(persisted.bonusEarned).toBe(0)
    expect(persisted.stockReservationStatus).toBe('committed')
    expect(persisted.stockReleasedAt).toBeUndefined()
    expect(persisted).not.toHaveProperty('status')
    expect(persisted).not.toHaveProperty('trackingNumber')
    expect(persisted.language).toBe('ru')
  })

  it('B1: the line snapshot (title, SKU, brand, image, category) comes from the DB product', async () => {
    await POST(makeRequest({
      ...VALID_ORDER,
      items: [{ id: 'p1', title: 'ДОРОГОЙ ТОВАР', sku: 'FAKE', brand: 'Fake', image: 'https://evil.example/x.png', category: 'equipment', rating: 5, stock: 9999, quantity: 2 }],
    }))
    const [item] = (await persistedOrder()).items
    expect(item).toEqual({
      id: 'p1', title: 'Shampoo Pro 1000ml', sku: 'REAL-P1', brand: 'Real Brand', image: '/real/p1.jpg',
      category: 'hair', rating: 4, stock: 10, price: 25, quantity: 2, lineKey: 'p1',
    })
    expect(dbProducts).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['p1'] } } }))
  })

  it('B1: a forged unit price is ignored — the line price and totals come from server pricing', async () => {
    await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'p1', quantity: 2, price: 0.01 }], subtotal: 0.02, total: 0.02 }))
    expect(recomputeOrderPricing).toHaveBeenCalledWith(expect.objectContaining({ items: [{ id: 'p1', quantity: 2 }] }), fakeTx)
    const persisted = await persistedOrder()
    expect(persisted.items[0].price).toBe(25)
    expect(persisted).toMatchObject({ subtotal: 50, total: 64 })
  })

  it('B1: a variant choice is re-derived from the product (price adjustment and label from DB)', async () => {
    await POST(makeRequest({
      ...VALID_ORDER,
      items: [{ id: 'p1', quantity: 2, selectedVariants: [{ groupName: 'Size', value: '500ml', priceAdjustment: -24 }], variantLabel: 'Size: 2000ml' }],
    }))
    const [item] = (await persistedOrder()).items
    expect(item).toMatchObject({
      selectedVariants: [{ groupName: 'Size', value: '500ml', priceAdjustment: -5 }],
      variantLabel: 'Size: 500ml',
      lineKey: 'p1::Size=500ml',
    })
  })

  it('tells pricing which variant a line holds, so identical-product campaigns count variants apart', async () => {
    await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'p1', quantity: 2, selectedVariants: [{ groupName: 'Size', value: '500ml' }] }] }))
    expect(recomputeOrderPricing).toHaveBeenCalledWith(expect.objectContaining({ items: [{ id: 'p1', quantity: 2, variantKey: buildVariantKey([{ groupName: 'Size', value: '500ml' }]) }] }), fakeTx)
  })

  it('B1: a variant the product does not offer rejects the order', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'p1', quantity: 1, selectedVariants: [{ groupName: 'Size', value: '5000ml' }] }] }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_variant', items: ['p1'] })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('B1: malformed line fields are rejected before any DB work', async () => {
    for (const items of [
      [{ id: 'p1', quantity: '2' }],
      [{ id: 'p1', quantity: 1, selectedVariants: 'Size=500ml' }],
      [null],
    ]) {
      expect((await POST(makeRequest({ ...VALID_ORDER, items }))).status).toBe(400)
    }
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('B1: a priced product missing from the snapshot read is reported unavailable', async () => {
    dbProducts.mockImplementation(async () => [])
    const res = await POST(makeRequest())
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'product_unavailable', items: ['p1'] })
  })

  it('B1: company legal details are rebuilt field by field, extra keys dropped', async () => {
    await POST(makeRequest({ ...VALID_ORDER, legalDetails: { ...COMPANY_LEGAL_DETAILS, vatNumber: ' LV40001234567 ', injected: 'x' } }))
    expect(vi.mocked(createServerOrder).mock.calls[0][0].legalDetails).toEqual({ ...COMPANY_LEGAL_DETAILS, vatNumber: 'LV40001234567' })
  })

  it('normal Paysera checkout still creates the payment link and stores its session id server-side', async () => {
    vi.mocked(createPayseraPaymentForOrder).mockResolvedValue({ payseraOrderId: 'pay-1', paymentUrl: 'https://bank.paysera.com/pay/1' })
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paysera' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, orderId: '1001', paymentUrl: 'https://bank.paysera.com/pay/1' })
    expect(createPayseraPaymentForOrder).toHaveBeenCalledWith(expect.objectContaining({ id: '1001', total: 64 }))
  })

  it('normal Paysera checkout fails the order when the gateway is down', async () => {
    vi.mocked(createPayseraPaymentForOrder).mockRejectedValue(new Error('gateway down'))
    vi.mocked(updateServerOrderPayment).mockResolvedValue(null)
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paysera' }))
    expect(res.status).toBe(502)
    expect(updateServerOrderPayment).toHaveBeenCalledWith('1001', { paymentStatus: 'failed' })
    expect(setAdminOrderNotificationPaymentStatusOverride).toHaveBeenCalledWith('1001', 'failed')
    // The order row exists: its admin e-mail still goes out once this error response is done.
    expect(vi.mocked(scheduleImmediateAdminOrderNotification).mock.calls[0][0]).toBe('1001')
  })

  it('keeps the outbox notification pending when Paysera paid evidence needs reconciliation', async () => {
    const paidEvidence = { sessionId: 'pay-1', amount: 6400, amountPaid: 6400, currency: 'EUR' }
    vi.mocked(createPayseraPaymentForOrder).mockResolvedValue({
      payseraOrderId: 'pay-1',
      paidEvidence,
    })
    vi.mocked(updateServerOrderPayment).mockRejectedValue(new Error('reconciliation unavailable'))

    const response = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paysera' }))

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'payment_reconciliation_pending', orderId: '1001' })
    expect(updateServerOrderPayment).toHaveBeenCalledWith(
      '1001',
      { paymentStatus: 'paid', paymentProvider: 'paysera' },
      paidEvidence,
    )
    expect(setAdminOrderNotificationPaymentStatusOverride).toHaveBeenCalledWith('1001', 'pending')
  })

  it('does not roll back or change a saved order when the customer email fails', async () => {
    vi.mocked(sendEmail).mockRejectedValue(new Error('smtp unavailable'))

    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    expect((await res.json()).order).toMatchObject({ id: '1001', paymentStatus: 'unpaid' })
    expect(createServerOrder).toHaveBeenCalledOnce()
    expect(updateServerOrderPayment).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalled())
  })

  it.each([undefined, 'false'])('rejects Paysera checkout before any order or gateway work when the flag is %s', async (flag) => {
    if (flag === undefined) vi.unstubAllEnvs()
    else vi.stubEnv('PAYSERA_CHECKOUT_ENABLED', flag)
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'paysera' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'payment_method_unavailable' })
    expect(createServerOrder).not.toHaveBeenCalled()
    expect(createPayseraPaymentForOrder).not.toHaveBeenCalled()
  })

  it('keeps bank transfer checkout working while Paysera is switched off', async () => {
    vi.stubEnv('PAYSERA_CHECKOUT_ENABLED', 'false')
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'bank' }))
    expect(res.status).toBe(200)
    expect(await persistedOrder()).toMatchObject({ paymentMethod: 'bank', paymentProvider: 'manual', paymentStatus: 'unpaid' })
    expect(createPayseraPaymentForOrder).not.toHaveBeenCalled()
  })

  it('does not mint a Paysera link for a duplicate resubmit while Paysera is switched off', async () => {
    vi.stubEnv('PAYSERA_CHECKOUT_ENABLED', 'false')
    vi.mocked(createServerOrder).mockRejectedValue(new ExistingCheckoutOrderError({
      id: '1001', paymentMethod: 'paysera', paymentStatus: 'unpaid', total: 64, language: 'ru',
    } as never))
    const res = await POST(makeRequest({ ...VALID_ORDER, paymentMethod: 'bank' }, 'checkout-ORD-001'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ success: true, orderId: '1001', idempotent: true })
    expect(body).not.toHaveProperty('paymentUrl')
    expect(createPayseraPaymentForOrder).not.toHaveBeenCalled()
  })

  it('normal cash checkout at the office persists an unpaid manual order', async () => {
    const res = await POST(makeRequest({ ...VALID_ORDER, deliveryMethod: 'pickup', pickupStoreId: 'riga-office', paymentMethod: 'cash' }))
    expect(res.status).toBe(200)
    expect(await persistedOrder()).toMatchObject({ paymentMethod: 'cash', paymentProvider: 'manual', paymentStatus: 'unpaid', pickupStoreId: 'riga-office' })
  })
  it('returns 503 before reservation cleanup, order creation or payment in maintenance', async () => {
    vi.mocked(assertGrinsCheckoutOpen).mockRejectedValueOnce(new CheckoutMaintenanceError())
    const response = await POST(makeRequest())
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'checkout_maintenance' })
    expect(releaseExpiredStockReservations).not.toHaveBeenCalled()
    expect(createServerOrder).not.toHaveBeenCalled()
    expect(createPayseraPaymentForOrder).not.toHaveBeenCalled()
  })

  it('passes bonus spend and promo code to authoritative pricing and persists only the applied promo', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ id: 'u1', email: 'ivan@example.com' } as never)
    vi.mocked(recomputeOrderPricing).mockResolvedValue({
      items: [{ id: 'p1', price: 25, quantity: 2, bonusRate: 0, fromCatalog: true }],
      subtotal: 50, discount: 5, tax: 7.81, delivery: 5, bonusSpent: 100, bonusEarned: 20, total: 49, promoApplied: true,
    })
    await POST(makeRequest({ ...VALID_ORDER, promoCode: ' SALE10 ', bonusSpent: 100 }))
    expect(recomputeOrderPricing).toHaveBeenCalledWith(expect.objectContaining({ promoCode: 'SALE10', bonusSpent: 100, userId: 'u1' }), fakeTx)
    expect(await persistedOrder()).toMatchObject({ promoCode: 'SALE10', discount: 5, bonusSpent: 100, bonusEarned: 20, total: 49, userId: 'u1' })
  })

  // ── Variant-linked products: the real catalog gate (getCatalogPrices) behind the route ──────

  describe('variant-linked products', () => {
    const shadeGroups = JSON.stringify([{
      name: 'Shade', required: true, options: [{ value: 'Shade 1', productId: 'vc-c1' }, { value: 'Shade 2', productId: 'vc-c2' }],
    }])
    const row = (id: string, price: number, technicalSpecs: Record<string, string>, over: Record<string, unknown> = {}) => ({
      id, title: `Synthetic ${id}`, brand: 'Synthetic', image: `/synthetic/${id}.jpg`, category: 'hair', rating: 0, stock: 5, sku: `SYN-${id.toUpperCase()}`,
      price, oldPrice: null, bulkPricingTiers: null, bonusRate: null, isActive: true, isDeleted: false,
      externalId: null, erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null, technicalSpecs, ...over,
    })
    const parentRow = (over: Record<string, unknown> = {}) => row('vc-parent', 99, { __variantGroupsJson: shadeGroups }, over)
    const childRow = (id: string, over: Record<string, unknown> = {}) => row(id, 12.5, { __variantParentId: 'vc-parent' }, over)

    /** Serves every product read of the checkout transaction (pricing, parent lookup, snapshot). */
    function productTable(rows: Array<ReturnType<typeof row>>) {
      dbProducts.mockImplementation((async ({ where }: { where: { id: { in: string[] }; isActive?: boolean; isDeleted?: boolean } }) =>
        rows.filter((candidate) => where.id.in.includes(candidate.id)
          && (where.isActive === undefined || candidate.isActive === where.isActive)
          && (where.isDeleted === undefined || candidate.isDeleted === where.isDeleted))) as never)
    }

    beforeEach(async () => {
      // Real catalog pricing over the fake transaction; only the error class is the route's (mocked) one.
      const actual = await vi.importActual<typeof import('@/lib/server-pricing')>('@/lib/server-pricing')
      vi.mocked(recomputeOrderPricing).mockImplementation(async (input, tx) => {
        const items = await actual.resolveLineItems(input.items, tx)
        const unavailable = items.filter((item) => !item.fromCatalog).map((item) => item.id)
        if (unavailable.length > 0) throw new ProductUnavailableError([...new Set(unavailable)])
        const invalid = items.filter((item) => item.invalidVariant).map((item) => item.id)
        if (invalid.length > 0) throw new InvalidVariantSelectionError(invalid)
        const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
        return { items, subtotal, discount: 0, tax: 0, delivery: 0, bonusSpent: 0, bonusEarned: 0, total: subtotal, promoApplied: false }
      })
    })

    it('rejects the parent id with 409 and persists no order', async () => {
      productTable([parentRow(), childRow('vc-c1'), childRow('vc-c2')])
      const res = await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'vc-parent', quantity: 1 }] }))
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'product_unavailable', items: ['vc-parent'] })
      await expect(vi.mocked(createServerOrder).mock.results[0].value).rejects.toBeInstanceOf(ProductUnavailableError)
      expect(sendEmail).not.toHaveBeenCalled()
    })

    it('sells a validly linked child: its own price and SKU, no variant selection in the snapshot', async () => {
      productTable([parentRow(), childRow('vc-c1'), childRow('vc-c2')])
      const res = await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'vc-c1', quantity: 2, price: 0.01 }] }))
      expect(res.status).toBe(200)
      const [item] = (await persistedOrder()).items
      expect(item).toMatchObject({ id: 'vc-c1', sku: 'SYN-VC-C1', price: 12.5, quantity: 2, lineKey: 'vc-c1' })
      expect(item.selectedVariants ?? []).toEqual([])
      expect(item).not.toHaveProperty('variantLabel')
    })

    it.each([
      ['its parent is inactive', [parentRow({ isActive: false }), childRow('vc-c1')]],
      ['its parent no longer lists it', [parentRow({ technicalSpecs: { __variantGroupsJson: JSON.stringify([{ name: 'Shade', required: true, options: [{ value: 'Shade 2', productId: 'vc-c2' }] }]) } }), childRow('vc-c1')]],
      ['it carries the mark of another parent', [parentRow(), childRow('vc-c1', { technicalSpecs: { __variantParentId: 'vc-elsewhere' } })]],
    ])('rejects a child when %s', async (_case, rows) => {
      productTable(rows)
      const res = await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'vc-c1', quantity: 1 }] }))
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'product_unavailable', items: ['vc-c1'] })
    })

    it.each([[true, 400], [false, 200]])('a text option that is required: %s, left open, gives %i', async (required, status) => {
      productTable([row('p1', 25, { __variantGroupsJson: JSON.stringify([{ name: 'Size', required, options: [{ value: 'L', priceAdjustment: 5 }] }]) })])
      const res = await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'p1', quantity: 1 }] }))
      expect(res.status).toBe(status)
      if (required) expect(await res.json()).toEqual({ error: 'invalid_variant', items: ['p1'] })
      else expect((await persistedOrder()).items[0].price).toBe(25)
    })

    it('charges and snapshots a text option with its price adjustment', async () => {
      productTable([row('p1', 25, DB_PRODUCT_P1.technicalSpecs)])
      const res = await POST(makeRequest({ ...VALID_ORDER, items: [{ id: 'p1', quantity: 2, selectedVariants: [{ groupName: 'Size', value: '500ml' }] }] }))
      expect(res.status).toBe(200)
      const [item] = (await persistedOrder()).items
      expect(item).toMatchObject({
        id: 'p1', price: 20, quantity: 2,
        selectedVariants: [{ groupName: 'Size', value: '500ml', priceAdjustment: -5 }],
        variantLabel: 'Size: 500ml', lineKey: 'p1::Size=500ml',
      })
    })
  })
})
vi.mock('@/lib/grins-import-maintenance', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/grins-import-maintenance')>(),
  assertGrinsCheckoutOpen: vi.fn().mockResolvedValue(undefined),
}))
