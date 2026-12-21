import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { CheckoutMaintenanceError } from '@/lib/grins-import-maintenance'
import { getDeliveryLocations } from '@/lib/delivery-locations'
import { calcDeliveryFee } from '@/lib/delivery'

const { authenticateMock, pricingMock, persistMock, productFindMock, orderFindMock, orderCountMock } = vi.hoisted(() => ({
  authenticateMock: vi.fn(), pricingMock: vi.fn(), persistMock: vi.fn(),
  productFindMock: vi.fn(), orderFindMock: vi.fn(), orderCountMock: vi.fn(),
}))
vi.mock('@/lib/api-helpers', () => ({
  authenticateRequest: authenticateMock,
  parsePagination: () => ({ page: 1, limit: 20, offset: 0 }),
  errorResponse: (error: string, status = 400) => NextResponse.json({ error }, { status }),
  successResponse: (data: unknown, status = 200) => NextResponse.json({ success: true, data }, { status }),
}))
vi.mock('@/lib/server-pricing', () => ({
  recomputeOrderPricing: pricingMock,
  InvalidVariantSelectionError: class InvalidVariantSelectionError extends Error { constructor(public readonly items: string[]) { super(`Invalid variant selection: ${items.join(', ')}`) } },
  ProductUnavailableError: class ProductUnavailableError extends Error { constructor(public items: string[]) { super('unavailable') } },
}))
vi.mock('@/lib/orders-data-store', async () => {
  class InsufficientStockError extends Error { constructor(public items: string[]) { super('stock') } }
  class ExistingCheckoutOrderError extends Error { constructor(public order: { id: string }) { super('existing') } }
  class PromoCodeUsageLimitError extends Error {}
  return { createServerOrder: persistMock, InsufficientStockError, ExistingCheckoutOrderError, PromoCodeUsageLimitError }
})
// Test-only Riga service area (real list not approved yet).
vi.mock('@/lib/shipping-settings-server', async () => ({ getShippingSettings: async () => {
  const settings = structuredClone((await import('@/lib/commerce-settings')).DEFAULT_COMMERCE_SETTINGS)
  settings.delivery.courier_riga.enabled = true
  settings.delivery.courier_riga.status = 'ready'
  settings.delivery.courier_riga.serviceAreaCities = ['Riga']
  return settings
} }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  product: { findMany: productFindMock }, order: { findMany: orderFindMock, count: orderCountMock },
} }))

vi.mock('@/lib/order-admin-notification-dispatch', () => ({ scheduleImmediateAdminOrderNotification: vi.fn() }))
import { scheduleImmediateAdminOrderNotification } from '@/lib/order-admin-notification-dispatch'
import { GET, POST } from './route'
import { ExistingCheckoutOrderError, InsufficientStockError } from '@/lib/orders-data-store'

const request = (method: string, body?: unknown, query = '', idempotencyKey?: string) => new NextRequest(`https://shop.test/api/v1/orders${query}`, {
  method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : undefined,
})

describe('/api/v1/orders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authenticateMock.mockResolvedValue({ authenticated: true, user: {
      id: 'api-user', email: 'buyer@test.com', companyId: 'company-a', apiAccess: true,
    } })
    persistMock.mockImplementation(async (order, prepare) => ({ id: '1001', ...(await prepare({} as never)) }))
  })

  it.each([
    { deliveryMethod: 'courier', address: { country: 'LV' } },
    { deliveryMethod: 'courier', address: { address: 'Street', city: 'Riga', postalCode: '1001' } },
    { deliveryMethod: 'courier_latvia', address: { country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001' } },
    { deliveryMethod: 'courier_riga', address: { country: 'LV', address: 'Street 1', city: 'Jelgava', postalCode: 'LV-3001' } },
    { deliveryMethod: 'post', address: { country: 'LV' } },
    { deliveryMethod: 'post', deliveryLocationId: 'fake', address: { country: 'LV' } },
    { deliveryMethod: 'pickup', address: { country: 'LV' } },
    { deliveryMethod: 'unknown', address: { country: 'LV' } },
    { deliveryMethod: 'venipak_courier', address: { country: 'LV' } },
    { deliveryMethod: 'pickup', pickupStoreId: 'riga-office', address: { country: 'LT' } },
    { deliveryMethod: 'post', deliveryLocationId: getDeliveryLocations('post', 'EE')[0].id, address: { country: 'LV' } },
    { deliveryMethod: 'venipak', deliveryLocationId: getDeliveryLocations('post', 'LV')[0].id, address: { country: 'LV' } },
  ])('rejects invalid destinations before persistence: %j', async destination => {
    const response = await POST(request('POST', { items: [{ productId: 'p1', quantity: 1 }], ...destination }))
    expect(response.status).toBe(400)
    expect(persistMock).not.toHaveBeenCalled()
    expect(pricingMock).not.toHaveBeenCalled()
  })

  it.each(['LT', 'EE'] as const)('persists %s and authoritative locker snapshot with foreign pricing', async country => {
    const locker = getDeliveryLocations('post', country)[0]
    productFindMock.mockResolvedValue([{ id: 'p1', title: 'Trusted', stock: 5 }])
    pricingMock.mockImplementation(async input => ({ items: [{ price: 60, quantity: 1 }], subtotal: 60,
      discount: 0, tax: 10.41, delivery: calcDeliveryFee(input.deliveryMethod, 60, input.country),
      total: 60 + calcDeliveryFee(input.deliveryMethod, 60, input.country),
    }))
    const response = await POST(request('POST', {
      items: [{ productId: 'p1', quantity: 1 }], address: { country, address: 'forged' },
      deliveryMethod: 'post', deliveryLocationId: locker.id, deliveryLocation: { name: 'forged' },
    }))
    expect(response.status).toBe(201)
    expect((await response.json()).data.order).toMatchObject({ country, delivery: 8, total: 68, deliveryLocation: locker })
    expect(pricingMock).toHaveBeenCalledWith(expect.objectContaining({ country }), expect.anything())
  })

  it.each(['Payments.CheckMoneyOrder', 'DevPartner.Payments.PaySera', 'unknown'])(
    'does not let a new order use the historical method %s', async (payment) => {
      const response = await POST(request('POST', {
        items: [{ productId: 'p1', quantity: 1 }], address: { country: 'LV' },
        deliveryMethod: 'pickup', pickupStoreId: 'riga-office', payment,
      }))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_payment_method' })
      expect(persistMock).not.toHaveBeenCalled()
      expect(pricingMock).not.toHaveBeenCalled()
    },
  )

  it('refuses an order above the pricing limit before any work', async () => {
    const response = await POST(request('POST', {
      items: Array.from({ length: 501 }, (_, i) => ({ productId: `p${i}`, quantity: 1 })),
      deliveryMethod: 'pickup', pickupStoreId: 'riga-office', address: { country: 'LV' },
    }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Invalid items' })
    expect(productFindMock).not.toHaveBeenCalled()
    expect(persistMock).not.toHaveBeenCalled()
  })

  it('requires company scope before listing orders', async () => {
    authenticateMock.mockResolvedValue({ authenticated: true, user: { id: 'u1', apiAccess: true } })
    expect((await GET(request('GET'))).status).toBe(400)
    expect(orderFindMock).not.toHaveBeenCalled()
  })
  it('does not return a released duplicate as a newly accepted order', async () => {
    persistMock.mockRejectedValue(new ExistingCheckoutOrderError({ id: '1001', stockReservationStatus: 'released' } as never))
    productFindMock.mockResolvedValue([])
    const response = await POST(request('POST', {
      items: [{ productId: 'p1', quantity: 1 }], deliveryMethod: 'pickup', pickupStoreId: 'imanta', address: { country: 'LV' },
    }, '', 'checkout-released-123'))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'stock_reservation_expired' })
  })

  it('always scopes list queries to the authenticated company', async () => {
    orderFindMock.mockResolvedValue([])
    orderCountMock.mockResolvedValue(0)
    const response = await GET(request('GET', undefined, '?paymentStatus=paid&sortBy=total&sortOrder=asc'))
    expect(response.status).toBe(200)
    expect(orderFindMock).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 'company-a', paymentStatus: 'paid' }, orderBy: { total: 'asc' },
    }))
  })

  it('rejects writes from a browser session without API write access', async () => {
    authenticateMock.mockResolvedValue({ authenticated: true, user: { id: 'u1', companyId: 'company-a', apiAccess: false } })
    expect((await POST(request('POST', { items: [{ productId: 'p1', quantity: 1 }], deliveryMethod: 'courier_riga', address: { country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001' } }))).status).toBe(403)
    expect(pricingMock).not.toHaveBeenCalled()
  })

  it('requires a company scope for API writes', async () => {
    authenticateMock.mockResolvedValue({ authenticated: true, user: { id: 'api-user', apiAccess: true } })
    const response = await POST(request('POST', { items: [{ productId: 'p1', quantity: 1 }], deliveryMethod: 'courier_riga', address: { country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001' } }))
    expect(response.status).toBe(400)
    expect(pricingMock).not.toHaveBeenCalled()
  })

  it('ignores client prices and persists totals returned by server pricing', async () => {
    pricingMock.mockResolvedValue({
      items: [{ id: 'p1', quantity: 2, price: 50 }], subtotal: 100, tax: 21, delivery: 0,
      discount: 0, total: 121, promoApplied: false,
    })
    productFindMock.mockResolvedValue([{ id: 'p1', title: 'Trusted title', brand: 'Brand', image: null, category: 'hair', rating: 5, stock: 8 }])
    const response = await POST(request('POST', {
      items: [{ productId: 'p1', quantity: 2, price: 0.01 }], deliveryMethod: 'courier_riga', address: { firstName: 'A', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001', country: 'LV' }, total: 0.01,
    }))
    expect(response.status).toBe(201)
    expect(pricingMock).toHaveBeenCalledWith(expect.objectContaining({ items: [{ id: 'p1', quantity: 2 }] }), expect.anything())
    const responseBody = await response.json()
    expect(responseBody.data).toMatchObject({ orderId: '1001', total: 121 })
    expect(persistMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(Function),
      expect.objectContaining({ notificationSource: 'api_v1' }),
    )
    expect(scheduleImmediateAdminOrderNotification).toHaveBeenCalledOnce()
    expect(vi.mocked(scheduleImmediateAdminOrderNotification).mock.calls[0][0]).toBe('1001')
  })

  it('persists legacy API notes as the customer comment, not an internal admin note', async () => {
    pricingMock.mockResolvedValue({
      items: [{ id: 'p1', quantity: 1, price: 50 }], subtotal: 50, tax: 8.68, delivery: 0,
      discount: 0, total: 50, promoApplied: false,
    })
    productFindMock.mockResolvedValue([{ id: 'p1', title: 'Trusted title', brand: 'Brand', image: null, category: 'hair', rating: 5, stock: 8 }])

    const response = await POST(request('POST', {
      items: [{ productId: 'p1', quantity: 1 }],
      deliveryMethod: 'courier_riga',
      address: { firstName: 'A', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001', country: 'LV' },
      notes: '  Call before delivery.  ',
    }))

    expect(response.status).toBe(201)
    expect(persistMock.mock.calls[0][0]).toMatchObject({ customerComment: 'Call before delivery.' })
    expect((await response.json()).data.notes).toBe('Call before delivery.')
  })

  it('maps stock conflicts to 409 without hiding the affected products', async () => {
    pricingMock.mockRejectedValue(new InsufficientStockError(['p1']))
    const response = await POST(request('POST', { items: [{ productId: 'p1', quantity: 5 }], deliveryMethod: 'courier_riga', address: { country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001' } }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Insufficient stock for: p1' })
    expect(persistMock).toHaveBeenCalledOnce()
    expect(scheduleImmediateAdminOrderNotification).not.toHaveBeenCalled()
  })

  it('prices and stores the chosen variant and rejects an unknown one', async () => {
    const specs = { __variantGroupsJson: JSON.stringify([{ name: 'Size', options: [{ value: 'L' }, { value: 'S' }] }]) }
    productFindMock.mockResolvedValue([{ id: 'p1', title: 'Trusted', stock: 5, technicalSpecs: specs }])
    pricingMock.mockResolvedValue({
      items: [{ price: 10, quantity: 3 }], subtotal: 30, discount: 10, tax: 3.47, delivery: 0, total: 20,
      lineDiscounts: [{ index: 0, campaignId: 'g', discountedUnits: 1, discount: 10 }],
      giftRules: [{ index: 0, rules: [{ campaignId: 'g' }] }],
    })
    const body = (value: string) => ({
      items: [{ productId: 'p1', quantity: 3, selectedVariants: [{ groupName: 'Size', value }] }], deliveryMethod: 'pickup', pickupStoreId: 'imanta', address: { country: 'LV' },
    })
    const response = await POST(request('POST', body('L')))
    expect(response.status).toBe(201)
    expect(pricingMock).toHaveBeenCalledWith(expect.objectContaining({ items: [{ id: 'p1', quantity: 3, variantKey: '[["Size","L"]]' }] }), expect.anything())
    expect((await response.json()).data.order.items[0]).toMatchObject({
      price: 10, lineKey: 'p1::Size=L', variantLabel: 'Size: L', selectedVariants: [{ groupName: 'Size', value: 'L' }],
      promotionDiscount: 10, promotionDiscountedUnits: 1, promotionId: 'g', promotionRules: [{ campaignId: 'g' }],
    })
    persistMock.mockClear()
    expect((await POST(request('POST', body('XL')))).status).toBe(400)
    expect((await POST(request('POST', { ...body('L'), items: [{ productId: 'p1', quantity: 1, selectedVariants: 'L' }] }))).status).toBe(400)
    expect(persistMock).not.toHaveBeenCalled()
  })

  it('rejects an order without a required variant with 400', async () => {
    const { InvalidVariantSelectionError } = await import('@/lib/server-pricing')
    pricingMock.mockRejectedValue(new InvalidVariantSelectionError(['p1']))
    persistMock.mockImplementation(async (order, prepare) => prepare(undefined) ?? order)
    const response = await POST(request('POST', { items: [{ productId: 'p1', quantity: 1 }], deliveryMethod: 'pickup', pickupStoreId: 'imanta', address: { country: 'LV' } }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Invalid variant selection: p1' })
  })

  it('rejects products that are not for sale (no ERP B2B price / inactive) with 409', async () => {
    const { ProductUnavailableError } = await import('@/lib/server-pricing')
    pricingMock.mockRejectedValue(new ProductUnavailableError(['p1']))
    const response = await POST(request('POST', { items: [{ productId: 'p1', quantity: 1 }], deliveryMethod: 'courier_riga', address: { country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001' } }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Products not available for sale: p1' })
  })
  it('returns a controlled error when a campaign quote is too complex', async () => {
    const { PricingComplexityError } = await import('@/lib/cart-limits')
    productFindMock.mockResolvedValue([])
    pricingMock.mockRejectedValueOnce(new PricingComplexityError())
    const response = await POST(request('POST', { items: [{ productId: 'p1', quantity: 1 }], deliveryMethod: 'courier_riga', address: { country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001' } }))
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ error: 'pricing_too_complex' })
  })

  it('rejects repeated configurations and an excessive aggregate quantity', async () => {
    for (const items of [[{ productId: 'p1', quantity: 1 }, { productId: 'p1', quantity: 1 }],
      Array.from({ length: 11 }, (_, i) => ({ productId: `p${i}`, quantity: i === 10 ? 1 : 1000 }))]) {
      const response = await POST(request('POST', { items, deliveryMethod: 'courier_riga', address: { country: 'LV' } }))
      expect(response.status).toBe(400)
    }
    expect(pricingMock).not.toHaveBeenCalled()
  })

  it('returns 503 when shared order creation is closed for price import', async () => {
    persistMock.mockRejectedValueOnce(new CheckoutMaintenanceError())
    const response = await POST(request('POST', {
      items: [{ productId: 'p1', quantity: 1 }], deliveryMethod: 'courier_riga', address: { country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001' },
    }))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'checkout_maintenance' })
  })

  it('returns an existing tenant order for a repeated idempotency key', async () => {
    persistMock.mockRejectedValue(new ExistingCheckoutOrderError({
      id: '1001', total: 121, paymentStatus: 'unpaid', createdAt: '2026-08-31T00:00:00Z',
    } as never))
    productFindMock.mockResolvedValue([])
    const response = await POST(request('POST', {
      items: [{ productId: 'p1', quantity: 1 }], deliveryMethod: 'courier_riga', address: { country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001' },
    }, '', 'integration-request-123'))
    expect(response.status).toBe(200)
    expect((await response.json()).data).toMatchObject({ orderId: '1001', idempotent: true })
    const persisted = persistMock.mock.calls[0][0]
    expect(persisted.checkoutKey).toMatch(/^[a-f0-9]{64}$/)
  })
})
