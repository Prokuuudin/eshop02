import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'
import { GRINS_CHECKOUT_GATE_KEY as GATE_KEY } from '@/lib/grins-import-maintenance'
import type { ServerOrder } from '@/lib/orders-data-types'
import type { ServerUser } from '@/lib/server-auth'

// "Buy X, get Y free" through the real route handlers on PostgreSQL: the customer, partner API and
// staff orders get the same free units, and the returns of an order, also concurrent ones, never
// refund more than was paid. Synthetic data only. Run against a disposable DB:
//   ALLOW_GIFT_DB_TESTS=isolated-postgres DATABASE_URL=postgresql://…@127.0.0.1:…/… \
//     npx vitest run --config vitest.integration.config.ts tests/integration/gift-orders-postgres.integration.test.ts
// CI runs it in the `account-merge-postgres` job against a postgres service container.
const suite = process.env.ALLOW_GIFT_DB_TESTS === 'isolated-postgres' ? describe : describe.skip

const tag = randomUUID().slice(0, 8)
const account = (id: string, platformRole: 'customer' | 'admin'): ServerUser => ({
  id: `${id}-${tag}`, email: `${id}-${tag}@example.invalid`, platformRole,
  approvalRequired: false, auditLoggingEnabled: false, bonusPoints: 0, mustChangePassword: false, createdAt: new Date().toISOString(),
})
const buyer = account('gift-buyer', 'customer')
const staff = account('gift-staff', 'admin')
const auth = vi.hoisted(() => ({ user: null as unknown }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/server-auth', () => ({
  getServerUser: async () => auth.user,
  requireAdminPermission: async () => auth.user,
}))
vi.mock('@/lib/api-helpers', () => ({
  authenticateRequest: async () => ({ authenticated: true, user: { ...(auth.user as ServerUser), companyId: 'gift-it-company', apiAccess: true } }),
  parsePagination: () => ({ page: 1, limit: 20, offset: 0 }),
  errorResponse: (error: string, status = 400) => NextResponse.json({ error }, { status }),
  successResponse: (data: unknown, status = 200) => NextResponse.json({ data }, { status }),
}))
vi.mock('@/lib/rate-limit', async (original) => ({ ...await original<object>(), checkRateLimit: async () => ({ allowed: true }) }))
vi.mock('@/lib/mailer', () => ({ sendEmail: async () => undefined }))
vi.mock('@/lib/order-admin-notification-dispatch', () => ({ scheduleImmediateAdminOrderNotification: () => undefined }))

suite('gift orders and returns on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let routes: {
    shop: typeof import('@/app/api/orders/route')
    partner: typeof import('@/app/api/v1/orders/route')
    staff: typeof import('@/app/api/admin/orders/route')
    staffEdit: typeof import('@/lib/orders-data-store')['updateServerOrderByAdmin']
    returns: typeof import('@/app/api/returns/route')
    decision: typeof import('@/app/api/returns/[id]/route')
  }
  const P = { a: `gift-${tag}-a`, b: `gift-${tag}-b`, c: `gift-${tag}-c`, sized: `gift-${tag}-sized` }
  const KEYS = [GATE_KEY, 'promo-campaigns']
  let saved: Array<{ key: string; value: unknown }> = []

  beforeAll(async () => {
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'gift order integration tests')
    ;({ prisma } = await import('@/lib/prisma'))
    routes = {
      shop: await import('@/app/api/orders/route'), partner: await import('@/app/api/v1/orders/route'), staff: await import('@/app/api/admin/orders/route'),
      staffEdit: (await import('@/lib/orders-data-store')).updateServerOrderByAdmin,
      returns: await import('@/app/api/returns/route'), decision: await import('@/app/api/returns/[id]/route'),
    }
    saved = await prisma.keyValueSetting.findMany({ where: { key: { in: KEYS } }, select: { key: true, value: true } })
    for (const { id, email, platformRole } of [buyer, staff]) {
      await prisma.user.create({ data: { id, email, passwordHash: 'x', platformRole, updatedAt: new Date() } })
    }
    const sizes = { __variantGroupsJson: JSON.stringify([{ name: 'Size', required: true, options: [{ value: 'S' }, { value: 'L' }] }]) }
    for (const [id, price, technicalSpecs] of [[P.a, 12, {}], [P.b, 10, {}], [P.c, 8, {}], [P.sized, 5, sizes]] as const) {
      await prisma.product.create({ data: {
        id, title: `Synthetic ${id}`, brand: `Gift ${tag}`, price, category: 'hair', isActive: true, stock: 100, image: '/placeholder.png',
        images: [], badges: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [], technicalSpecs,
      } })
    }
    await setSetting(GATE_KEY, { checkoutClosed: false })
  })

  const setSetting = (key: string, value: object) =>
    prisma.keyValueSetting.upsert({ where: { key }, create: { key, value }, update: { value } })
  const campaign = (patch: object = {}) => ({
    id: 'gift', name: 'Gift', description: '', type: 'buy_x_get_y', discountPercent: 0, startDate: '2020-01-01', endDate: '', active: true,
    targetCategories: [], targetSubcategories: [], targetBrands: [`Gift ${tag}`], minOrderAmount: 0,
    giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, createdAt: '2020-01-01', updatedAt: '2020-01-01', ...patch,
  })

  beforeEach(async () => {
    vi.stubEnv('BUY_X_GET_Y_ENABLED', 'true')
    auth.user = buyer
    await setSetting('promo-campaigns', [campaign()])
  })

  afterEach(async () => {
    const ids = (await prisma.order.findMany({ where: { email: buyer.email }, select: { id: true } })).map(({ id }) => id)
    await prisma.returnRequest.deleteMany({ where: { orderId: { in: ids } } })
    await prisma.orderNotificationOutbox.deleteMany({ where: { orderId: { in: ids } } })
    await prisma.stockAllocation.deleteMany({ where: { orderId: { in: ids } } })
    await prisma.orderStatusRecord.deleteMany({ where: { orderId: { in: ids } } })
    await prisma.order.deleteMany({ where: { id: { in: ids } } })
    await prisma.product.updateMany({ where: { id: { in: Object.values(P) } }, data: { stock: 100 } })
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (!prisma) return
    await prisma.keyValueSetting.deleteMany({ where: { key: { in: KEYS } } })
    for (const { key, value } of saved) await setSetting(key, value as object)
    await prisma.product.deleteMany({ where: { id: { in: Object.values(P) } } })
    await prisma.user.deleteMany({ where: { id: { in: [buyer.id, staff.id] } } })
    await prisma.$disconnect()
  })

  const send = (path: string, body: object, method = 'POST') => new NextRequest(`http://localhost${path}`, { method, body: JSON.stringify(body) })
  type Line = { id: string; quantity: number; selectedVariants?: Array<{ groupName: string; value: string }> }
  const contact = { firstName: 'Synthetic', lastName: 'Buyer', email: buyer.email, phone: '+37120000000', country: 'LV', deliveryMethod: 'pickup', pickupStoreId: 'riga-office' }
  const checkout = (items: Line[], extra: object = {}) => routes.shop.POST(send('/api/orders', { order: {
    ...contact, paymentMethod: 'bank', language: 'ru', legalDetails: { customerType: 'individual' }, items, ...extra,
  } }))
  const stored = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id } })) as unknown as ServerOrder
  const place = async (items: Line[]) => {
    const response = await checkout(items)
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(200)
    await prisma.order.update({ where: { id: body.orderId }, data: { paymentStatus: 'paid' } })
    return stored(body.orderId)
  }
  const money = (order: ServerOrder) => [order.subtotal, order.discount, order.total].map(Number)
  const free = (order: ServerOrder) => order.items.map((item) => [item.id, item.promotionDiscountedUnits ?? 0, item.promotionDiscount ?? 0, item.promotionRules?.length ?? 0])
  const ABC: Line[] = [{ id: P.a, quantity: 1 }, { id: P.b, quantity: 1 }, { id: P.c, quantity: 1 }]

  const askReturn = async (orderId: string, items: object[], extra: object = {}) => {
    const response = await routes.returns.POST(send('/api/returns', { orderId, reason: 'defective', items, ...extra }))
    return { status: response.status, body: await response.json() as { returnId: string; refundAmount: number; error?: string } }
  }
  const decide = async (id: string, status: string) => {
    auth.user = staff
    const response = await routes.decision.PATCH(send(`/api/returns/${id}`, { status }, 'PATCH'), { params: Promise.resolve({ id }) })
    auth.user = buyer
    return { status: response.status, body: await response.json() }
  }

  it('gives the customer, the partner API and staff the same free unit and stores it with its rules', async () => {
    const shop = await place(ABC)
    expect(money(shop)).toEqual([30, 8, 22])
    expect(free(shop)).toEqual([[P.a, 0, 0, 1], [P.b, 0, 0, 1], [P.c, 1, 8, 1]])
    expect(shop.items.map((item) => item.price)).toEqual([12, 10, 8])

    const partner = await routes.partner.POST(send('/api/v1/orders', {
      items: ABC.map(({ id, quantity }) => ({ productId: id, quantity })), deliveryMethod: 'pickup', pickupStoreId: 'riga-office', address: { country: 'LV' },
    }))
    const partnerBody = await partner.json()
    expect(partner.status, JSON.stringify(partnerBody)).toBeLessThan(300)
    const [partnerOrder] = await prisma.order.findMany({ where: { email: buyer.email, id: { not: shop.id } } }) as unknown as ServerOrder[]
    expect(money(partnerOrder)).toEqual([30, 8, 22])
    expect(free(partnerOrder)).toEqual(free(shop))

    auth.user = staff
    const manual = await routes.staff.POST(send('/api/admin/orders', {
      ...contact, items: ABC.map((item, index) => ({ ...item, unitPrice: [12, 10, 8][index] })),
      paymentMethod: 'Invoice', paymentStatus: 'unpaid', discount: 2, expectedGiftDiscount: 8,
    }))
    const manualBody = await manual.json()
    expect(manual.status, JSON.stringify(manualBody)).toBeLessThan(300)
    const staffOrder = await stored(manualBody.order.id)
    expect(money(staffOrder)).toEqual([30, 8, 22])
    expect(free(staffOrder)).toEqual(free(shop))
  })

  it('charges the full price while the switch is off and tells the customer when the shown total is gone', async () => {
    const items = ABC
    vi.stubEnv('BUY_X_GET_Y_ENABLED', 'false')
    const refused = await checkout(items, { expectedTotal: 22 })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'order_total_changed', total: 30, discount: 0 })
    expect(await prisma.order.count({ where: { email: buyer.email } })).toBe(0)
    expect((await prisma.product.findUniqueOrThrow({ where: { id: P.a } })).stock).toBe(100)

    const order = await place(items)
    expect(money(order)).toEqual([30, 0, 30])
    expect(free(order).every(([, units, discount, rules]) => units === 0 && discount === 0 && rules === 0)).toBe(true)
  })

  it('counts variants of one product separately and returns the exact line', async () => {
    await setSetting('promo-campaigns', [campaign({ giftMechanic: 'same_product', buyQuantity: 1, productIds: [P.sized] })])
    const size = (value: string, quantity: number): Line => ({ id: P.sized, quantity, selectedVariants: [{ groupName: 'Size', value }] })
    expect(money(await place([size('S', 1), size('L', 1)]))).toEqual([10, 0, 10])
    const order = await place([size('S', 2), size('L', 1)])
    expect(money(order)).toEqual([15, 5, 10])
    const [small, large] = order.items
    expect((await askReturn(order.id, [{ productId: P.sized, lineKey: small.lineKey, quantity: 1 }], { preview: true })).body).toEqual({ refundAmount: 0 })
    expect((await askReturn(order.id, [{ productId: P.sized, lineKey: large.lineKey, quantity: 1 }], { preview: true })).body).toEqual({ refundAmount: 5 })
    // Both lines of the product at once: every unit goes back to stock.
    const all = await askReturn(order.id, [{ productId: P.sized, lineKey: small.lineKey, quantity: 2 }, { productId: P.sized, lineKey: large.lineKey, quantity: 1 }])
    expect(all.body.refundAmount).toBe(10)
    const before = (await prisma.product.findUniqueOrThrow({ where: { id: P.sized } })).stock
    expect((await decide(all.body.returnId, 'approved')).status).toBe(200)
    expect((await prisma.product.findUniqueOrThrow({ where: { id: P.sized } })).stock).toBe(before + 3)
  })

  it('refunds partial, repeated and full returns within the payment, also after the campaign has ended', async () => {
    const order = await place(ABC)
    vi.stubEnv('BUY_X_GET_Y_ENABLED', 'false')
    await setSetting('promo-campaigns', [])

    // The free unit brings nothing back.
    const gift = await askReturn(order.id, [{ productId: P.c, quantity: 1 }])
    expect([gift.status, gift.body.refundAmount]).toEqual([201, 0])
    expect((await decide(gift.body.returnId, 'approved')).body.return.refundAmount).toBe(0)
    // Nothing is free among the two goods left, they were paid in full.
    const second = await askReturn(order.id, [{ productId: P.a, quantity: 1 }])
    expect(second.body.refundAmount).toBe(12)
    expect((await decide(second.body.returnId, 'refunded')).status).toBe(200)
    const last = await askReturn(order.id, [{ productId: P.b, quantity: 1 }])
    expect(last.body.refundAmount).toBe(10)
    expect((await askReturn(order.id, [{ productId: P.b, quantity: 1 }])).body.error).toBe('quantity_exceeds_order')

    const whole = await place(ABC)
    expect((await askReturn(whole.id, ABC.map(({ id, quantity }) => ({ productId: id, quantity })), { preview: true })).body).toEqual({ refundAmount: 30 })
  })

  it('takes back the gift when a paid unit leaves and the group is broken', async () => {
    const order = await place(ABC)
    // Kept: 10 + 8 = 18 without a free unit, paid 22.
    const first = await askReturn(order.id, [{ productId: P.a, quantity: 1 }])
    expect(first.body.refundAmount).toBe(4)
    const rest = await askReturn(order.id, [{ productId: P.b, quantity: 1 }, { productId: P.c, quantity: 1 }])
    expect(rest.body.refundAmount).toBe(18)
  })

  it('never refunds more than was paid when returns are decided at the same time or reopened', async () => {
    const order = await place([{ id: P.a, quantity: 2 }, { id: P.b, quantity: 2 }, { id: P.c, quantity: 2 }])
    const paid = Number(order.total)
    const first = await askReturn(order.id, [{ productId: P.a, quantity: 2 }])
    const second = await askReturn(order.id, [{ productId: P.b, quantity: 2 }, { productId: P.c, quantity: 2 }])
    const results = await Promise.all([decide(first.body.returnId, 'approved'), decide(second.body.returnId, 'approved')])
    expect(results.map(({ status }) => status)).toEqual([200, 200])
    const decided = await prisma.returnRequest.findMany({ where: { orderId: order.id } })
    expect(decided.reduce((sum, row) => sum + Number(row.refundAmount), 0)).toBe(paid)

    // A rejected request frees its units for another one and cannot be approved on top of it.
    const other = await place([{ id: P.a, quantity: 1 }])
    const rejected = await askReturn(other.id, [{ productId: P.a, quantity: 1 }])
    await decide(rejected.body.returnId, 'rejected')
    const replacement = await askReturn(other.id, [{ productId: P.a, quantity: 1 }])
    expect((await decide(replacement.body.returnId, 'approved')).body.return.refundAmount).toBe(12)
    expect(await decide(rejected.body.returnId, 'approved')).toEqual({ status: 409, body: { error: 'quantity_exceeds_order', productId: P.a } })
  })

  it('recalculates the free units when staff edit the order, by the terms stored with it', async () => {
    const response = await checkout([{ id: P.a, quantity: 3 }])
    const { orderId } = await response.json()
    await setSetting('promo-campaigns', [])
    const edit = (quantity: number) => routes.staffEdit(orderId, {
      items: [{ id: P.a, quantity }], deliveryMethod: 'pickup', pickupStoreId: 'riga-office', country: 'LV', address: '', city: '',
    }, staff, send('/api/admin/orders', {}))
    await edit(2)
    expect(money(await stored(orderId))).toEqual([24, 0, 24])
    await edit(6)
    expect(money(await stored(orderId))).toEqual([72, 24, 48])
  })
})
