import { NEW_ORDER_VAT_MODEL, extractVat } from '@/lib/tax'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { AccountOwnerMissingError } from '@/lib/account-owner-lock'
import { NextRequest, NextResponse } from 'next/server'

const { txMock } = vi.hoisted(() => ({
  txMock: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/observability', () => ({
  getCorrelationId: vi.fn(() => 'admin-correlation-id'),
  logApiError: vi.fn(),
}))
// Test-only Riga service area (real list not approved yet).
vi.mock('@/lib/shipping-settings-server', async () => ({ getShippingSettings: vi.fn(async () => {
  const settings = structuredClone((await import('@/lib/commerce-settings')).DEFAULT_COMMERCE_SETTINGS)
  settings.delivery.courier_riga.enabled = true
  settings.delivery.courier_riga.status = 'ready'
  settings.delivery.courier_riga.serviceAreaCities = ['Riga']
  return settings
}) }))
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: vi.fn() }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission: vi.fn() }))
vi.mock('@/lib/order-admin-notification-dispatch', () => ({ scheduleImmediateAdminOrderNotification: vi.fn() }))
vi.mock('@/lib/invoice-customer-number', () => ({ getInvoiceCustomerNumbers: vi.fn(async () => ({})) }))
vi.mock('@/lib/orders-data-store', () => ({
  updateServerOrderByAdmin: vi.fn(),
  AdminOrderUpdateError: class AdminOrderUpdateError extends Error {
    code: string
    constructor(message: string, code: string) {
      super(message)
      this.code = code
    }
  },
  createServerOrder: vi.fn(),
  InsufficientStockError: class InsufficientStockError extends Error {
    items: string[]
    constructor(items: string[] = []) {
      super('insufficient stock')
      this.items = items
    }
  },
  PromoCodeUsageLimitError: class PromoCodeUsageLimitError extends Error {},
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    keyValueSetting: { findUnique: vi.fn(async () => null) },
    order: { findMany: vi.fn(), count: vi.fn() },
    orderStatusRecord: { findMany: vi.fn() },
    orderNote: { findMany: vi.fn() },
    orderOperationalException: { findMany: vi.fn() },
    product: { findMany: vi.fn() },
    user: { findFirst: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: txMock,
  },
}))

vi.mock('@/lib/staff-order-gifts', () => ({ evaluateStaffOrderGifts: vi.fn(async () => ({ discount: 0, eligibleAmount: 0, freeShipping: false })) }))

import { evaluateStaffOrderGifts } from '@/lib/staff-order-gifts'
import { requireAdminPermission } from '@/lib/server-auth'
import { prisma } from '@/lib/prisma'
import { createServerOrder, InsufficientStockError, PromoCodeUsageLimitError } from '@/lib/orders-data-store'
import { scheduleImmediateAdminOrderNotification } from '@/lib/order-admin-notification-dispatch'
import { DELETE, GET, POST } from './route'
import { getInvoiceCustomerNumbers } from '@/lib/invoice-customer-number'
import { NEW_SHOP_ORDER_WHERE } from '@/lib/order-origin'

const ADMIN_USER = { id: 'admin-1', email: 'admin@test.com', platformRole: 'admin' }

const VALID_BODY = {
  country: 'LV' as const,
  email: 'customer@example.com',
  firstName: 'Ivan',
  lastName: 'Petrov',
  phone: '+37126000000',
  items: [{ id: 'p1', quantity: 2, unitPrice: 25 }],
  deliveryMethod: 'courier_riga' as const,
  address: 'Riga st 1',
  city: 'Riga',
  postalCode: 'LV-1001',
  paymentMethod: 'Наличные',
  paymentStatus: 'unpaid' as const,
}

const CATALOG_PRODUCT = {
  id: 'p1', title: 'Shampoo Pro', brand: 'Brand', image: '/img.jpg', category: 'hair',
  rating: 4.5, stock: 10, isDeleted: false,
}

function makeRequest(body: Record<string, unknown> = VALID_BODY): NextRequest {
  return new NextRequest('http://localhost/api/admin/orders', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.orderOperationalException.findMany).mockResolvedValue([] as never)
  txMock.mockImplementation(async (cb: (tx: unknown) => unknown) => cb({
    orderStatusRecord: { create: vi.fn() },
    orderNote: { create: vi.fn() },
  }))
})

describe('GET /api/admin/orders', () => {
  it('returns status and note metadata with the same order page', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.order.findMany).mockResolvedValue([{
      id: 'order-1', items: [], createdAt: new Date('2026-08-01T10:00:00Z'),
    }] as never)
    vi.mocked(prisma.order.count).mockResolvedValue(1)
    vi.mocked(prisma.orderStatusRecord.findMany).mockResolvedValue([
      { orderId: 'order-1', status: 'delivered' },
    ] as never)
    vi.mocked(prisma.orderNote.findMany).mockResolvedValue([
      { orderId: 'order-1', note: 'Done' },
    ] as never)
    vi.mocked(prisma.orderOperationalException.findMany).mockResolvedValue([{
      orderId: 'order-1', code: 'late_payment_stock_unavailable', productIds: ['p1'],
      firstSeenAt: new Date('2026-08-01T10:05:00Z'), occurrences: 1,
    }] as never)

    const response = await GET(new NextRequest('http://localhost/api/admin/orders?take=50'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.statuses).toEqual({ 'order-1': 'delivered' })
    expect(body.notes).toEqual({ 'order-1': 'Done' })
    expect(body.orders[0].operationalExceptions).toEqual([expect.objectContaining({
      code: 'late_payment_stock_unavailable', productIds: ['p1'], occurrences: 1,
    })])
  })

  it('adds the database-backed payer card number to the admin invoice order', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.order.findMany).mockResolvedValue([{
      id: 'order-1', items: [], createdAt: new Date('2026-08-01T10:00:00Z'), userId: 'user-1',
    }] as never)
    vi.mocked(prisma.order.count).mockResolvedValue(1)
    vi.mocked(getInvoiceCustomerNumbers).mockResolvedValue({ 'order-1': 'HS-100' })

    const response = await GET(new NextRequest('http://localhost/api/admin/orders?take=50'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.orders[0].customerCardNumber).toBe('HS-100')
  })

  it('resolves a status filter to an id set before querying orders', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: 'order-1' }, { id: 'order-2' }] as never)
    vi.mocked(prisma.order.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.order.count).mockResolvedValue(0)

    await GET(new NextRequest('http://localhost/api/admin/orders?status=shipped'))

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1)
    const findManyArg = vi.mocked(prisma.order.findMany).mock.calls[0][0]
    expect(findManyArg?.where?.id).toEqual({ in: ['order-1', 'order-2'] })
  })

  it('ignores an unknown status value instead of filtering by it', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.order.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.order.count).mockResolvedValue(0)

    await GET(new NextRequest('http://localhost/api/admin/orders?status=bogus'))

    expect(prisma.$queryRaw).not.toHaveBeenCalled()
    const findManyArg = vi.mocked(prisma.order.findMany).mock.calls[0][0]
    expect(findManyArg?.where?.id).toBeUndefined()
  })

  it('lists only new-shop orders: list, count, search, status filter and pagination share the nopCommerce filter', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: '1094' }] as never)
    vi.mocked(prisma.order.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.order.count).mockResolvedValue(0)

    await GET(new NextRequest('http://localhost/api/admin/orders?search=anna&status=shipped&skip=50&take=50'))

    const findManyArg = vi.mocked(prisma.order.findMany).mock.calls[0][0]
    expect(findManyArg?.where?.AND).toEqual([NEW_SHOP_ORDER_WHERE])
    expect(findManyArg?.where?.OR).toBeDefined()
    expect(findManyArg?.where?.id).toEqual({ in: ['1094'] })
    expect(findManyArg?.skip).toBe(50)
    expect(vi.mocked(prisma.order.count).mock.calls[0][0]).toEqual({ where: findManyArg?.where })
  })

  it('includes imported nopCommerce history only when asked with history=all (admin customer profile)', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.order.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.order.count).mockResolvedValue(0)

    await GET(new NextRequest('http://localhost/api/admin/orders?search=anna%40example.com&take=200&history=all'))
    await GET(new NextRequest('http://localhost/api/admin/orders?history=yes'))

    expect(vi.mocked(prisma.order.findMany).mock.calls[0][0]?.where?.AND).toBeUndefined()
    expect(vi.mocked(prisma.order.findMany).mock.calls[1][0]?.where?.AND).toEqual([NEW_SHOP_ORDER_WHERE])
  })

  it('sorts by total when requested instead of the default date sort', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.order.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.order.count).mockResolvedValue(0)

    await GET(new NextRequest('http://localhost/api/admin/orders?sort=total&dir=asc'))

    const findManyArg = vi.mocked(prisma.order.findMany).mock.calls[0][0]
    expect(findManyArg?.orderBy).toEqual({ total: 'asc' })
  })
})

describe('POST /api/admin/orders', () => {
  it.each([undefined, 'fake-store'])('rejects pickup without a valid store (%s)', async pickupStoreId => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    const response = await POST(makeRequest({ ...VALID_BODY, deliveryMethod: 'pickup', pickupStoreId }))
    expect(response.status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it.each([
    { deliveryMethod: 'courier_latvia' },
    { deliveryMethod: 'courier' },
    { deliveryMethod: 'courier_riga', city: 'Jelgava' },
  ])('does not create a new order with a courier outside the Riga area: %j', async destination => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    const response = await POST(makeRequest({ ...VALID_BODY, ...destination }))
    expect(response.status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('creates pickup with the server store address and no stale locker', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null)
    vi.mocked(createServerOrder).mockImplementation(async order => ({ ...order, id: '1048' }))
    const response = await POST(makeRequest({ ...VALID_BODY, deliveryMethod: 'pickup', pickupStoreId: 'imanta', address: 'forged', deliveryLocationId: '9192' }))
    expect(response.status).toBe(201)
    const order = (await response.json()).order
    expect(order.pickupStoreId).toBe('imanta')
    expect(order.address).not.toBe('forged')
    expect(order.deliveryLocation).toBeUndefined()
    expect(order.total).toBe(50)
  })

  it('rejects non-admins before touching the database', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(
      NextResponse.json({ error: 'forbidden' }, { status: 403 })
    )

    const res = await POST(makeRequest())

    expect(res.status).toBe(403)
    expect(prisma.product.findMany).not.toHaveBeenCalled()
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('rejects a malformed body with 400 before any DB call', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)

    const res = await POST(makeRequest({ ...VALID_BODY, items: [] }))

    expect(res.status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('rejects an order referencing a product that does not exist (or is archived)', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([] as never) // p1 not found

    const res = await POST(makeRequest())
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.error).toBe('invalid_items')
    expect(body.items).toEqual(['p1'])
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it('rejects a soft-deleted product the same as a missing one', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([{ ...CATALOG_PRODUCT, isDeleted: true }] as never)

    const res = await POST(makeRequest())

    expect(res.status).toBe(400)
    expect(createServerOrder).not.toHaveBeenCalled()
  })

  it.each(['Payments.CheckMoneyOrder', 'DevPartner.Payments.PaySera', 'unknown'])(
    'reserves the historical method %s for imported orders', async (paymentMethod) => {
      vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
      const res = await POST(makeRequest({ ...VALID_BODY, paymentMethod }))
      expect(res.status).toBe(400)
      expect(createServerOrder).not.toHaveBeenCalled()
    },
  )

  it('creates the order under an admin-set unit price, recomputing totals server-side', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null as never) // no existing customer account
    vi.mocked(createServerOrder).mockResolvedValue({
      id: '1042', firstName: 'Ivan', lastName: 'Petrov', total: 55, items: [{}],
      paymentMethod: 'Наличные',
    } as never)

    const res = await POST(makeRequest({ ...VALID_BODY, discount: 5 }))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.order.id).toBe('1042')

    const orderArg = vi.mocked(createServerOrder).mock.calls[0][0]
    // 2 x €25 = €50 subtotal, minus €5 discount, plus €5 courier delivery = €50 total.
    // None of these figures come from a client-sent subtotal/total field - VALID_BODY
    // doesn't even include one - proving they're computed server-side from the items.
    expect(orderArg.subtotal).toBe(50)
    expect(orderArg.discount).toBe(5)
    expect(orderArg.items.map((item) => item.promotionDiscount)).toEqual([5])
    expect(orderArg.delivery).toBe(10)
    expect(orderArg.total).toBe(55)
    // VAT of every line: goods 8.68, the discount line -0.87, delivery 1.74.
    expect(orderArg.vatModel).toBe(NEW_ORDER_VAT_MODEL)
    expect(orderArg.tax).toBe(NEW_ORDER_VAT_MODEL === 'goods' ? extractVat(orderArg.subtotal - orderArg.discount) : 9.55)
    expect(orderArg.paymentProvider).toBe('manual')
    expect(orderArg.userId).toBeUndefined()
    expect(createServerOrder).toHaveBeenCalledWith(
      expect.any(Object),
      undefined,
      expect.objectContaining({ notificationSource: 'admin' }),
    )

    // Status starts 'confirmed' (staff already processed this sale) and it's
    // written in the same transaction as the audit entry.
    expect(txMock).toHaveBeenCalledTimes(1)
  })

  describe('gift campaigns', () => {
    const rules = [{ campaignId: 'g', giftMechanic: 'cheapest' as const, buyQuantity: 1, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }]
    beforeEach(() => {
      vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
      vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
      vi.mocked(prisma.user.findFirst).mockResolvedValue(null as never)
      vi.mocked(createServerOrder).mockImplementation(async (order) => ({ ...order, id: '1050' }))
      vi.mocked(evaluateStaffOrderGifts).mockResolvedValueOnce({
        discount: 25, eligibleAmount: 50, freeShipping: false, campaignName: '1+1',
        lineDiscounts: [{ index: 0, campaignId: 'g', discountedUnits: 1, discount: 25 }], giftRules: [{ index: 0, rules }],
      })
    })

    it('gives the same free units as the shop and drops the weaker promo code', async () => {
      const res = await POST(makeRequest({ ...VALID_BODY, discount: 5, promoCode: 'SALE', expectedGiftDiscount: 25 }))
      expect(res.status).toBe(201)
      const order = vi.mocked(createServerOrder).mock.calls[0][0]
      // The free unit is a 100% discount inside the goods line: VAT 4.34 of 25 + 1.74 of delivery.
      expect(order).toMatchObject({ subtotal: 50, discount: 25, delivery: 10, total: 35, tax: NEW_ORDER_VAT_MODEL === 'goods' ? extractVat(25) : 6.08, vatModel: NEW_ORDER_VAT_MODEL })
      expect(order.promoCode).toBeUndefined()
      expect(order.items[0]).toMatchObject({ price: 25, promotionDiscount: 25, promotionDiscountedUnits: 1, promotionId: 'g', promotionRules: rules })
      expect(evaluateStaffOrderGifts).toHaveBeenCalledWith(VALID_BODY.items)
    })

    it('keeps a larger manual discount alone', async () => {
      await POST(makeRequest({ ...VALID_BODY, discount: 30, promoCode: 'SALE' }))
      const order = vi.mocked(createServerOrder).mock.calls[0][0]
      expect(order).toMatchObject({ discount: 30, promoCode: 'SALE' })
      expect(order.items[0]).not.toHaveProperty('promotionRules')
    })

    it('does not create the order when the gift differs from the one staff saw', async () => {
      const res = await POST(makeRequest({ ...VALID_BODY, expectedGiftDiscount: 0 }))
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'gift_discount_changed', discount: 25 })
      expect(createServerOrder).not.toHaveBeenCalled()
    })
  })

  it('clamps a discount larger than the subtotal instead of producing a negative total', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null as never)
    vi.mocked(createServerOrder).mockResolvedValue({ id: '1043', firstName: 'Ivan', lastName: 'Petrov', total: 5, items: [{}], paymentMethod: 'Наличные' } as never)

    await POST(makeRequest({ ...VALID_BODY, discount: 9999 }))

    const orderArg = vi.mocked(createServerOrder).mock.calls[0][0]
    expect(orderArg.discount).toBe(50) // clamped to subtotal, not 9999
    expect(orderArg.total).toBe(10) // 50 - 50 + 5 delivery
  })

  it('attaches the existing customer account by email instead of creating an orphan order', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    vi.mocked(prisma.user.findFirst).mockResolvedValue({ id: 'u-9', companyId: 'company-1' } as never)
    vi.mocked(createServerOrder).mockResolvedValue({ id: '1044', firstName: 'Ivan', lastName: 'Petrov', total: 55, items: [{}], paymentMethod: 'Наличные' } as never)

    await POST(makeRequest())

    const orderArg = vi.mocked(createServerOrder).mock.calls[0][0]
    expect(orderArg.userId).toBe('u-9')
    expect(orderArg.companyId).toBe('company-1')
  })

  it('re-resolves the customer once when the looked-up account was merged away meanwhile', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    vi.mocked(prisma.user.findFirst)
      .mockResolvedValueOnce({ id: 'legacy-1', companyId: null } as never)
      .mockResolvedValueOnce({ id: 'card-1', companyId: null } as never)
    vi.mocked(createServerOrder)
      .mockRejectedValueOnce(new AccountOwnerMissingError('legacy-1'))
      .mockResolvedValueOnce({ id: '1045', firstName: 'Ivan', lastName: 'Petrov', total: 55, items: [{}], paymentMethod: 'Наличные' } as never)

    const response = await POST(makeRequest())

    expect(response.status).toBeLessThan(300)
    expect(vi.mocked(createServerOrder).mock.calls.map(([order]) => order.userId)).toEqual(['legacy-1', 'card-1'])
  })

  it('maps InsufficientStockError to 409 with the offending item ids', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null as never)
    vi.mocked(createServerOrder).mockRejectedValue(new InsufficientStockError(['p1']))

    const res = await POST(makeRequest())
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('insufficient_stock')
    expect(body.items).toEqual(['p1'])
  })

  it('maps PromoCodeUsageLimitError to 409', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null as never)
    vi.mocked(createServerOrder).mockRejectedValue(new PromoCodeUsageLimitError())

    const res = await POST(makeRequest({ ...VALID_BODY, promoCode: 'WELCOME10' }))

    expect(res.status).toBe(409)
  })

  it('still returns 201 with a warning if the order was created but the status/note write failed', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
    vi.mocked(prisma.product.findMany).mockResolvedValue([CATALOG_PRODUCT] as never)
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null as never)
    vi.mocked(createServerOrder).mockResolvedValue({ id: '1045', firstName: 'Ivan', lastName: 'Petrov', total: 55, items: [{}], paymentMethod: 'Наличные' } as never)
    txMock.mockRejectedValueOnce(new Error('db hiccup'))

    const res = await POST(makeRequest())
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.order.id).toBe('1045')
    expect(body.warning).toBe('order_saved_status_note_failed')
    expect(createServerOrder).toHaveBeenCalledWith(
      expect.any(Object),
      undefined,
      expect.objectContaining({ notificationSource: 'admin' }),
    )
    expect(scheduleImmediateAdminOrderNotification).toHaveBeenCalledOnce()
    expect(vi.mocked(scheduleImmediateAdminOrderNotification).mock.calls[0][0]).toBe('1045')
  })
})

describe('DELETE /api/admin/orders', () => {
  function makeDeleteTx(overrides: { status?: string | null; invoices?: number; outboxRows?: number } = {}) {
    const calls: string[] = []
    const record = (name: string, result: unknown = { count: 0 }) => vi.fn(async () => { calls.push(name); return result })
    const tx = {
      $queryRaw: vi.fn(async () => [{ id: '1043' }]),
      order: {
        findUnique: vi.fn(async () => ({ id: '1043', firstName: 'Ivan', lastName: 'Petrov' })),
        delete: record('order.delete', { id: '1043' }),
      },
      orderStatusRecord: {
        findUnique: vi.fn(async () => (overrides.status === null ? null : { status: overrides.status ?? 'cancelled' })),
        deleteMany: record('orderStatusRecord.deleteMany'),
      },
      invoice: { count: vi.fn(async () => overrides.invoices ?? 0) },
      returnRequest: { count: vi.fn(async () => 0) },
      stockAllocation: { count: vi.fn(async () => 0) },
      promoCodeRedemption: { deleteMany: record('promoCodeRedemption.deleteMany') },
      bonusTransaction: { updateMany: record('bonusTransaction.updateMany') },
      orderNote: { deleteMany: record('orderNote.deleteMany') },
      orderNotificationOutbox: { deleteMany: record('orderNotificationOutbox.deleteMany', { count: overrides.outboxRows ?? 1 }) },
    }
    txMock.mockImplementation(async (cb: (client: unknown) => unknown) => cb(tx))
    return { tx, calls }
  }

  function makeDeleteRequest(orderId = '1043'): NextRequest {
    return new NextRequest(`http://localhost/api/admin/orders?orderId=${orderId}`, { method: 'DELETE' })
  }

  beforeEach(() => {
    vi.mocked(requireAdminPermission).mockResolvedValue(ADMIN_USER as never)
  })

  it('deletes the outbox row of a cancelled order before the order itself', async () => {
    const { tx, calls } = makeDeleteTx({ outboxRows: 1 })

    const res = await DELETE(makeDeleteRequest())

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(tx.orderNotificationOutbox.deleteMany).toHaveBeenCalledWith({ where: { orderId: '1043' } })
    expect(calls.indexOf('orderNotificationOutbox.deleteMany')).toBeLessThan(calls.indexOf('order.delete'))
    expect(txMock).toHaveBeenCalledTimes(1)
  })

  it('deletes a cancelled order that has no outbox row', async () => {
    const { tx } = makeDeleteTx({ outboxRows: 0 })

    const res = await DELETE(makeDeleteRequest())

    expect(res.status).toBe(200)
    expect(tx.order.delete).toHaveBeenCalledWith({ where: { id: '1043' } })
  })

  it('returns 500 and relies on the single transaction when the order delete fails', async () => {
    const { tx } = makeDeleteTx()
    tx.order.delete.mockRejectedValueOnce(Object.assign(new Error('fk'), { code: 'P2003' }))

    const res = await DELETE(makeDeleteRequest())

    expect(res.status).toBe(500)
    expect(txMock).toHaveBeenCalledTimes(1)
    expect(tx.orderNotificationOutbox.deleteMany).toHaveBeenCalledTimes(1)
  })

  it.each([
    { name: 'a not-cancelled order', overrides: { status: 'pending' }, status: 409, error: 'order_must_be_cancelled' },
    { name: 'an order without a status record', overrides: { status: null }, status: 409, error: 'order_must_be_cancelled' },
    { name: 'an order with an invoice', overrides: { invoices: 1 }, status: 409, error: 'order_has_related_records' },
  ])('keeps refusing to delete $name and leaves its outbox row untouched', async ({ overrides, status, error }) => {
    const { tx } = makeDeleteTx(overrides)

    const res = await DELETE(makeDeleteRequest())

    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ error })
    expect(tx.orderNotificationOutbox.deleteMany).not.toHaveBeenCalled()
    expect(tx.order.delete).not.toHaveBeenCalled()
  })

  it('returns 404 for a missing order without deleting anything', async () => {
    const { tx } = makeDeleteTx()
    tx.order.findUnique.mockResolvedValueOnce(null as never)

    const res = await DELETE(makeDeleteRequest())

    expect(res.status).toBe(404)
    expect(tx.orderNotificationOutbox.deleteMany).not.toHaveBeenCalled()
  })
})
