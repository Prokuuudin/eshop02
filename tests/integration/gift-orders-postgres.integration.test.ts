import { NEW_ORDER_VAT_MODEL, extractVat } from '@/lib/tax'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'
import { GRINS_CHECKOUT_GATE_KEY as GATE_KEY } from '@/lib/grins-import-maintenance'
import type { ServerOrder } from '@/lib/orders-data-types'
import type { ServerUser } from '@/lib/server-auth'

// "Buy X, get Y free" through the real route handlers on PostgreSQL: the customer, partner API and
// staff orders get the same free units, and the returns of an order, also concurrent ones, never
// refund more than was paid. The refund rules are checked for the ordinary discounts as well, with
// the gift switch off. Synthetic data only. Run against a disposable DB:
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
  requireAdmin: async () => auth.user,
}))
vi.mock('@/lib/api-helpers', () => ({
  authenticateRequest: async () => ({ authenticated: true, user: { ...(auth.user as ServerUser), companyId: 'gift-it-company', apiAccess: true } }),
  parsePagination: () => ({ page: 1, limit: 20, offset: 0 }),
  errorResponse: (error: string, status = 400) => NextResponse.json({ error }, { status }),
  successResponse: (data: unknown, status = 200) => NextResponse.json({ data }, { status }),
}))
vi.mock('@/lib/rate-limit', async (original) => ({ ...await original<object>(), checkRateLimit: async () => ({ allowed: true }) }))
const mail = vi.hoisted(() => ({ send: vi.fn(async (..._args: unknown[]) => undefined) }))
vi.mock('@/lib/mailer', () => ({ sendEmail: mail.send }))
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
    fullRefund: typeof import('@/app/api/admin/orders/full-refund/route')
    notify: typeof import('@/app/api/admin/returns/notify/route')
    invoices: typeof import('@/app/api/invoices/route')
  }
  const P = { a: `gift-${tag}-a`, b: `gift-${tag}-b`, c: `gift-${tag}-c`, sized: `gift-${tag}-sized` }
  const KEYS = [GATE_KEY, 'promo-campaigns']
  let saved: Array<{ key: string; value: unknown }> = []

  beforeAll(async () => {
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'gift order integration tests')
    ;({ prisma } = await import('@/lib/prisma'))
    routes = {
      invoices: await import('@/app/api/invoices/route'),
      shop: await import('@/app/api/orders/route'), partner: await import('@/app/api/v1/orders/route'), staff: await import('@/app/api/admin/orders/route'),
      staffEdit: (await import('@/lib/orders-data-store')).updateServerOrderByAdmin,
      returns: await import('@/app/api/returns/route'), decision: await import('@/app/api/returns/[id]/route'),
      fullRefund: await import('@/app/api/admin/orders/full-refund/route'), notify: await import('@/app/api/admin/returns/notify/route'),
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
    await prisma.invoice.deleteMany({ where: { orderId: { in: ids } } })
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
  const place = async (items: Line[], extra: object = {}) => {
    const response = await checkout(items, extra)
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
  const decide = async (id: string, status: string, extra: object = {}) => {
    auth.user = staff
    const response = await routes.decision.PATCH(send(`/api/returns/${id}`, { status, ...extra }, 'PATCH'), { params: Promise.resolve({ id }) })
    auth.user = buyer
    return { status: response.status, body: await response.json() }
  }

  it('gives the customer, the partner API and staff the same free unit and stores it with its rules', async () => {
    const shop = await place(ABC)
    expect(shop.vatModel).toBe(NEW_ORDER_VAT_MODEL)
    expect(money(shop)).toEqual([30, 8, 22])
    expect(free(shop)).toEqual([[P.a, 0, 0, 1], [P.b, 0, 0, 1], [P.c, 1, 8, 1]])
    expect(shop.items.map((item) => item.price)).toEqual([12, 10, 8])

    const partner = await routes.partner.POST(send('/api/v1/orders', {
      items: ABC.map(({ id, quantity }) => ({ productId: id, quantity })), deliveryMethod: 'pickup', pickupStoreId: 'riga-office', address: { country: 'LV' }, email: buyer.email,
    }))
    const partnerBody = await partner.json()
    expect(partner.status, JSON.stringify(partnerBody)).toBeLessThan(300)
    const [partnerOrder] = await prisma.order.findMany({ where: { email: buyer.email, id: { not: shop.id } } }) as unknown as ServerOrder[]
    expect(partnerOrder.vatModel).toBe(NEW_ORDER_VAT_MODEL)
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
    expect(staffOrder.vatModel).toBe(NEW_ORDER_VAT_MODEL)
    expect(money(staffOrder)).toEqual([30, 8, 22])
    expect(free(staffOrder)).toEqual(free(shop))
  })

  it('rejects a stale VAT preview before creation but replays an already committed checkout across writer modes', async () => {
    const otherModel = NEW_ORDER_VAT_MODEL === 'goods' ? 'lines' : 'goods'
    const request = (expectedVatModel: string, key: string) => new NextRequest('http://localhost/api/orders', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ order: { ...contact, paymentMethod: 'bank', language: 'en', items: [{ id: P.a, quantity: 1 }], expectedVatModel } }),
    })
    const before = await prisma.product.findUniqueOrThrow({ where: { id: P.a } })
    const refused = await routes.shop.POST(request(otherModel, 'stale-' + tag))
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'order_vat_model_changed' })
    expect(await prisma.order.count({ where: { email: buyer.email } })).toBe(0)
    expect((await prisma.product.findUniqueOrThrow({ where: { id: P.a } })).stock).toBe(before.stock)
    const key = 'cross-release-' + tag
    const accepted = await routes.shop.POST(request(NEW_ORDER_VAT_MODEL, key))
    expect(accepted.status).toBe(200)
    const order = await accepted.json()
    const replay = await routes.shop.POST(request(otherModel, key))
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ orderId: order.orderId, idempotent: true, order: { vatModel: NEW_ORDER_VAT_MODEL } })
    expect(await prisma.order.count({ where: { email: buyer.email } })).toBe(1)
    expect((await prisma.product.findUniqueOrThrow({ where: { id: P.a } })).stock).toBe(before.stock - 1)
  })

  it('freezes corporate invoice VAT at issuance even when the order is edited later', async () => {
    const response = await checkout([{ id: P.a, quantity: 1 }])
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(200)
    const original = await stored(body.orderId)
    expect(original.vatModel).toBe(NEW_ORDER_VAT_MODEL)
    auth.user = staff
    const invoiceId = 'vat-invoice-' + tag
    const issued = await routes.invoices.POST(send('/api/invoices', {
      id: invoiceId, invoiceNumber: invoiceId, companyId: 'synthetic', orderId: original.id,
      subtotal: 0.01, taxAmount: 0, total: 0.01,
    }))
    expect(issued.status, JSON.stringify(await issued.clone().json())).toBe(200)
    const before = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
    expect(before.vatSnapshot).toMatchObject({ model: NEW_ORDER_VAT_MODEL })
    if (NEW_ORDER_VAT_MODEL === 'lines') expect(before.vatSnapshot).toMatchObject({ breakdown: { vat: Number(original.tax), gross: Number(original.total) } })
    else expect(Number(original.tax)).toBe(extractVat(Number(original.subtotal) - Number(original.discount)))
    const edited = await routes.staffEdit(original.id, {
      items: [{ id: P.a, quantity: 2 }], deliveryMethod: 'pickup', pickupStoreId: 'riga-office', country: 'LV', address: 'Office', city: 'Riga',
    }, staff, send('/api/admin/orders', {}))
    expect(edited.vatModel).toBe(NEW_ORDER_VAT_MODEL)
    expect(edited.total).toBe(24)
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toEqual(before)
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
    expect((await askReturn(order.id, [{ productId: P.sized, lineKey: small.lineKey, quantity: 1 }], { preview: true })).body).toEqual({ refundAmount: 0, preliminary: false })
    expect((await askReturn(order.id, [{ productId: P.sized, lineKey: large.lineKey, quantity: 1 }], { preview: true })).body).toEqual({ refundAmount: 5, preliminary: false })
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
    expect((await askReturn(whole.id, ABC.map(({ id, quantity }) => ({ productId: id, quantity })), { preview: true })).body).toEqual({ refundAmount: 30, preliminary: false })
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

  it('stores several campaigns on one line for the customer and the partner API, and edits and returns them', async () => {
    await setSetting('promo-campaigns', [
      campaign({ productIds: [P.a, P.b] }), campaign({ id: 'single', name: '1+1', buyQuantity: 1, maxApplications: 1, productIds: [P.a] }),
      campaign({ id: 'sale', name: 'Sale', type: 'discount', discountPercent: 25 }),
    ])
    // Six units for 12: a pair (1+1), a group (2+1) and one unit with 25%; b and c only have the percentage.
    const items = [{ id: P.a, quantity: 6 }, { id: P.c, quantity: 1 }]
    const shop = await place(items)
    expect(money(shop)).toEqual([80, 29, 51])
    expect(shop.items[0].promotions).toEqual([
      { campaignId: 'gift', units: 1, discount: 12 }, { campaignId: 'sale', units: 1, discount: 3 }, { campaignId: 'single', units: 1, discount: 12 },
    ])
    expect(shop.items[0]).toMatchObject({ promotionDiscount: 27, promotionRules: [{ campaignId: 'gift' }, { campaignId: 'single' }], promotionTerms: [{ campaignId: 'sale', percent: 25 }] })
    expect(shop.items[1]).toMatchObject({ promotionDiscount: 2, promotions: [{ campaignId: 'sale', units: 1, discount: 2 }] })

    const partner = await routes.partner.POST(send('/api/v1/orders', {
      items: [...items].reverse().map(({ id, quantity }) => ({ productId: id, quantity })), deliveryMethod: 'pickup', pickupStoreId: 'riga-office', address: { country: 'LV' }, email: buyer.email,
    }))
    expect(partner.status, JSON.stringify(await partner.json())).toBeLessThan(300)
    const [partnerOrder] = await prisma.order.findMany({ where: { email: buyer.email, id: { not: shop.id } } }) as unknown as ServerOrder[]
    expect(money(partnerOrder)).toEqual([80, 29, 51])
    expect([...partnerOrder.items].reverse().map((item) => item.promotions)).toEqual(shop.items.map((item) => item.promotions))

    // Everything below follows the conditions stored with the orders.
    await setSetting('promo-campaigns', [])
    vi.stubEnv('BUY_X_GET_Y_ENABLED', 'false')
    const edit = (quantity: number, city = '') => routes.staffEdit(partnerOrder.id, {
      items: [{ id: P.a, quantity }, { id: P.c, quantity: 1 }], deliveryMethod: 'pickup', pickupStoreId: 'riga-office', country: 'LV', address: '', city,
    }, staff, send('/api/admin/orders', {}))
    await edit(2)
    expect(money(await stored(partnerOrder.id))).toEqual([32, 14, 18])
    await edit(6)
    expect(money(await stored(partnerOrder.id))).toEqual([80, 29, 51])

    const refunds: number[] = []
    for (const [productId, quantity] of [[P.c, 1], [P.a, 1], [P.a, 3], [P.a, 2]] as const) {
      const asked = await askReturn(shop.id, [{ productId, quantity }])
      refunds.push((await decide(asked.body.returnId, 'approved')).body.return.refundAmount)
    }
    // c at its price; then the unit with 25%; then the group; the pair last.
    expect(refunds).toEqual([6, 9, 24, 12])
    expect(refunds.reduce((sum, amount) => sum + amount, 0)).toBe(51)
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

  describe('ordinary discounts, with the gift switch off', () => {
    const D = { a: `disc-${tag}-a`, b: `disc-${tag}-b`, c: `disc-${tag}-c` }
    const line = `disc-${tag}-line`
    const code = `DISC${tag.toUpperCase()}`
    const ALL: Line[] = [{ id: D.a, quantity: 2 }, { id: D.b, quantity: 1 }, { id: D.c, quantity: 1 }]
    const sale = (patch: object) => setSetting('promo-campaigns', [campaign({ id: 'sale', type: 'discount', discountPercent: 35, targetBrands: [], ...patch })])
    const promo = (data: object) => prisma.promoCode.create({ data: { id: `promo-${tag}`, code, discount: 10, ...data } })
    const shares = (order: ServerOrder) => order.items.map((item) => item.promotionDiscount ?? 0)
    const cents = (value: unknown) => Math.round(Number(value) * 100)
    const returnLetters = () => mail.send.mock.calls.filter(([, subject]) => /возврат/i.test(String(subject)))
    const stockOf = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).stock
    /** Returns one unit after another in the given order, every one decided before the next. */
    const returnUnits = async (order: ServerOrder, units: string[]) => {
      const amounts: number[] = []
      for (const productId of units) {
        const asked = await askReturn(order.id, [{ productId, quantity: 1 }])
        const decided = await decide(asked.body.returnId, 'approved')
        expect(decided.status, JSON.stringify(decided.body)).toBe(200)
        amounts.push(decided.body.return.refundAmount)
      }
      return amounts
    }
    // Insert a historical snapshot with the old model from the start. Rewriting
    // a newly issued lines order is deliberately prohibited by the migration.
    const historicalCopy = async (order: ServerOrder, overrides: { items?: ServerOrder['items']; tax?: number; total?: number; paymentMethod?: string; vatModel?: 'net' }) => {
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } })
      const id = order.id + '-historical'
      await prisma.order.create({ data: {
        id, createdAt: row.createdAt, items: overrides.items ?? order.items, subtotal: row.subtotal,
        discount: row.discount, tax: overrides.tax ?? row.tax, delivery: row.delivery, total: overrides.total ?? row.total,
        vatModel: overrides.vatModel ?? null, deliveryMethod: row.deliveryMethod,
        paymentMethod: overrides.paymentMethod ?? row.paymentMethod, paymentStatus: row.paymentStatus,
        paymentProvider: row.paymentProvider, firstName: row.firstName, lastName: row.lastName,
        email: row.email, phone: row.phone, address: row.address, city: row.city, country: row.country, userId: row.userId,
      } })
      return stored(id)
    }
    /** An order as an older release stored it: the discount without its split. */
    const historical = async () => {
      await sale({ targetBrands: [`Disc ${tag}`] })
      const order = await place(ALL)
      const items = order.items.map(({ promotionDiscount: _split, ...item }) => item)
      const old = await historicalCopy(order, { items })
      // Neither the campaign nor the prices of today may matter.
      await sale({ targetBrands: ['Something else'], discountPercent: 90 })
      return old
    }

    beforeAll(async () => {
      for (const [id, price, brand, category] of [[D.a, 12.35, `Disc ${tag}`, 'hair'], [D.b, 9.99, `Plain ${tag}`, 'face'], [D.c, 7.77, `Disc ${tag}`, 'face']] as const) {
        await prisma.product.create({ data: {
          id, title: `Synthetic ${id}`, brand, price, category, isActive: true, stock: 100, image: '/placeholder.png',
          images: [], badges: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [], technicalSpecs: {},
        } })
      }
      await prisma.brandLine.create({ data: { id: line, key: line, brandKey: `disc-${tag}`, slug: 'line', names: {}, kind: 'line', origin: 'admin', depth: 0 } })
      await prisma.productBrandLine.create({ data: { productId: D.c, brandLineId: line, origin: 'admin' } })
    })
    beforeEach(async () => {
      vi.stubEnv('BUY_X_GET_Y_ENABLED', 'false')
      mail.send.mockClear()
      await setSetting('promo-campaigns', [])
      await prisma.product.updateMany({ where: { id: { in: Object.values(D) } }, data: { stock: 100 } })
    })
    afterEach(async () => {
      await prisma.promoCodeRedemption.deleteMany({ where: { promoCodeId: `promo-${tag}` } })
      await prisma.promoCode.deleteMany({ where: { id: `promo-${tag}` } })
    })
    afterAll(async () => {
      await prisma.productBrandLine.deleteMany({ where: { brandLineId: line } })
      await prisma.brandLine.deleteMany({ where: { id: line } })
      await prisma.product.deleteMany({ where: { id: { in: Object.values(D) } } })
    })

    it('refunds a line in full when its own discount was rounded to nothing', async () => {
      const [dear, cheap] = [`disc-${tag}-dear`, `disc-${tag}-cheap`]
      for (const [id, price] of [[dear, 100], [cheap, 0.4]] as const) {
        await prisma.product.create({ data: {
          id, title: `Synthetic ${id}`, brand: id, price, category: 'hair', isActive: true, stock: 100, image: '/placeholder.png',
          images: [], badges: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [], technicalSpecs: {},
        } })
      }
      try {
        await setSetting('promo-campaigns', [
          campaign({ id: 'quarter', type: 'discount', discountPercent: 25, targetBrands: [dear] }),
          campaign({ id: 'one', type: 'discount', discountPercent: 1, targetBrands: [cheap] }),
        ])
        const order = await place([{ id: dear, quantity: 1 }, { id: cheap, quantity: 1 }])
        expect(money(order)).toEqual([100.4, 25, 75.4])
        expect(shares(order)).toEqual([25, 0])
        expect(await returnUnits(order, [cheap, dear])).toEqual([0.4, 75])
      } finally {
        await prisma.product.deleteMany({ where: { id: { in: [dear, cheap] } } })
      }
    })

    it('adds up campaigns on different brands, compares a promo code with all of them and refunds every line by its own discount', async () => {
      await setSetting('promo-campaigns', [
        campaign({ id: 'one', type: 'discount', discountPercent: 25, targetBrands: [`Disc ${tag}`] }),
        campaign({ id: 'two', type: 'discount', discountPercent: 35, targetBrands: [`Plain ${tag}`] }),
      ])
      const order = await place(ALL)
      // 25% of 32.47 = 8.12; 35% of 9.99 = 3.50.
      expect(money(order)).toEqual([42.46, 11.62, 30.84])
      expect(shares(order).reduce((sum, share) => sum + cents(share), 0)).toBe(1162)
      expect(order.items[1]).toMatchObject({ promotionDiscount: 3.5, promotions: [{ campaignId: 'two', units: 1, discount: 3.5 }] })
      expect(order.items.every((item) => !item.promotionId && !item.promotionRules)).toBe(true)

      await promo({ discount: 28 })
      expect([money(await place(ALL, { promoCode: code }))[1], (await prisma.promoCode.findUniqueOrThrow({ where: { code } })).usedCount]).toEqual([11.89, 1])

      const amounts = await returnUnits(order, [D.b, D.a, D.c, D.a])
      expect(amounts[0]).toBe(6.49)
      expect(amounts.reduce((sum, amount) => sum + cents(amount), 0)).toBe(3084)
    })

    it.each<[string, () => Promise<unknown>, string | undefined, number[]]>([
      ['a brand campaign', () => sale({ targetBrands: [`Disc ${tag}`] }), undefined, [8.64, 0, 2.72]],
      ['a category campaign', () => sale({ targetCategories: ['face'] }), undefined, [0, 3.5, 2.72]],
      ['a product line campaign', () => sale({ targetBrandLineIds: [line] }), undefined, [0, 0, 2.72]],
      ['a campaign on everything', () => sale({}), undefined, [8.64, 3.5, 2.72]],
      ['a promo code for one product', () => promo({ appliesTo: 'products', productIds: [D.b], discount: 50 }), code, [0, 5, 0]],
      ['a fixed promo code for a brand', () => promo({ appliesTo: 'brands', brands: [`Disc ${tag}`], discountType: 'fixed', discountValue: 5 }), code, [3.8, 0, 1.2]],
      ['a promo code for a product line', () => promo({ appliesTo: 'brand_lines', brandLineIds: [line] }), code, [0, 0, 0.78]],
    ])('splits %s by line and refunds exactly that', async (_, prepare, promoCode, expected) => {
      await prepare()
      const order = await place(ALL, promoCode ? { promoCode } : {})
      expect(shares(order)).toEqual(expected)
      expect(expected.reduce((sum, share) => sum + cents(share), 0)).toBe(cents(order.discount))

      // The offer ends and prices change after the purchase.
      await setSetting('promo-campaigns', [])
      await prisma.product.update({ where: { id: D.b }, data: { price: 99 } })
      const paid = cents(order.total) - cents(order.delivery)
      const value = (index: number) => cents(order.items[index].price) * order.items[index].quantity - cents(expected[index])
      const [b, firstA, c, secondA] = await returnUnits(order, [D.b, D.a, D.c, D.a])
      expect([cents(b), cents(firstA) + cents(secondA), cents(c)]).toEqual([value(1), value(0), value(2)])
      expect(cents(b) + cents(firstA) + cents(secondA) + cents(c)).toBe(paid)
      expect(await Promise.all([D.a, D.b, D.c].map(stockOf))).toEqual([100, 100, 100])
      expect((await askReturn(order.id, [{ productId: D.a, quantity: 1 }])).body.error).toBe('quantity_exceeds_order')
      await prisma.product.update({ where: { id: D.b }, data: { price: 9.99 } })
    })

    it('splits a manual discount of a staff order and one of the partner API', async () => {
      auth.user = staff
      const manual = await routes.staff.POST(send('/api/admin/orders', {
        ...contact, items: ALL.map((item, index) => ({ ...item, unitPrice: [12.35, 9.99, 7.77][index] })), paymentMethod: 'Invoice', paymentStatus: 'paid', discount: 5,
      }))
      const staffOrder = await stored((await manual.json()).order.id)
      expect(shares(staffOrder).reduce((sum, share) => sum + cents(share), 0)).toBe(500)
      auth.user = buyer
      await sale({ targetBrands: [`Disc ${tag}`] })
      await routes.partner.POST(send('/api/v1/orders', {
        items: ALL.map(({ id, quantity }) => ({ productId: id, quantity })), deliveryMethod: 'pickup', pickupStoreId: 'riga-office', address: { country: 'LV' }, email: buyer.email,
      }))
      const [partnerOrder] = await prisma.order.findMany({ where: { email: buyer.email, id: { not: staffOrder.id } } }) as unknown as ServerOrder[]
      expect(shares(partnerOrder)).toEqual([8.64, 0, 2.72])
    })

    it('lets staff confirm or correct the amount of a historical order within the payment, with an audit record', async () => {
      const order = await historical()
      const paid = cents(order.total) - cents(order.delivery)
      const asked = await askReturn(order.id, [{ productId: D.b, quantity: 1 }])
      const refused = await decide(asked.body.returnId, 'approved')
      expect(refused).toMatchObject({ status: 409, body: { error: 'refund_confirmation_required', refund: { preliminary: true, refundedBefore: 0 } } })
      expect(cents(refused.body.refund.remaining)).toBe(paid)
      const estimate = refused.body.refund.refundAmount as number
      expect(estimate).toBeLessThan(9.99)

      expect((await decide(asked.body.returnId, 'approved', { confirmedRefundAmount: 9.99 })).body.error).toBe('refund_reason_required')
      expect((await decide(asked.body.returnId, 'approved', { confirmedRefundAmount: (paid + 1) / 100, reason: 'Synthetic reason' })).body.error).toBe('refund_exceeds_remaining')
      expect(await stockOf(D.b)).toBe(99)
      const reason = 'This product was not part of the sale'
      expect((await decide(asked.body.returnId, 'approved', { confirmedRefundAmount: 9.99, reason })).body.return.refundAmount).toBe(9.99)
      expect(await stockOf(D.b)).toBe(100)

      const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: 'return', entityId: asked.body.returnId, action: 'return.refund_confirmed' } })
      expect(audit).toMatchObject({ actorUserId: staff.id, adminEmail: staff.email, reason, before: { calculatedAmount: estimate, preliminary: true }, after: { refundAmount: 9.99, status: 'approved' } })
      expect(audit.at).toBeInstanceOf(Date)

      // The confirmed amount holds for the payout and the letter.
      auth.user = staff
      expect((await routes.notify.POST(send('/api/admin/returns/notify', { returnId: asked.body.returnId }))).status).toBe(200)
      expect(String(returnLetters()[0][2])).toContain('€9.99')
      auth.user = buyer
      expect((await decide(asked.body.returnId, 'refunded')).body.return).toMatchObject({ status: 'refunded', refundAmount: 9.99 })
      expect(await stockOf(D.b)).toBe(100)

      const rest = await askReturn(order.id, [{ productId: D.a, quantity: 2 }, { productId: D.c, quantity: 1 }])
      const last = await decide(rest.body.returnId, 'approved')
      expect(cents(last.body.refund.remaining)).toBe(paid - 999)
      expect((await decide(rest.body.returnId, 'approved', { confirmedRefundAmount: last.body.refund.refundAmount })).status).toBe(200)
      const rows = await prisma.returnRequest.findMany({ where: { orderId: order.id } })
      expect(rows.reduce((sum, row) => sum + cents(row.refundAmount), 0)).toBe(paid)
    })

    it('lets staff refund the payment of an old order with VAT on top, and never changes that order', async () => {
      const order = await place(ALL)
      const goods = cents(order.total) - cents(order.delivery)
      const paid = Math.round(goods * 1.21)
      const { id } = await historicalCopy(order, {
        vatModel: 'net', paymentMethod: 'Payments.CheckMoneyOrder', tax: (paid - goods) / 100,
        total: (paid + cents(order.delivery)) / 100,
      })
      const historicalRow = await prisma.order.findUniqueOrThrow({ where: { id } })

      const first = await askReturn(id, [{ productId: D.b, quantity: 1 }])
      expect((await decide(first.body.returnId, 'refunded')).body).toMatchObject({
        error: 'refund_confirmation_required', refund: { refundAmount: 9.99, preliminaryReason: 'paid_above_goods', remaining: paid / 100 },
      })
      const reason = 'Paid with VAT on top'
      expect((await decide(first.body.returnId, 'refunded', { confirmedRefundAmount: 12.09, reason })).body.return).toMatchObject({ status: 'refunded', refundAmount: 12.09 })

      const rest = await askReturn(id, [{ productId: D.a, quantity: 2 }, { productId: D.c, quantity: 1 }])
      const left = (paid - 1209) / 100
      expect((await decide(rest.body.returnId, 'refunded', { confirmedRefundAmount: left + 0.01, reason })).body.error).toBe('refund_exceeds_remaining')
      expect((await decide(rest.body.returnId, 'refunded', { confirmedRefundAmount: left, reason })).body.return.refundAmount).toBe(left)
      expect(await prisma.order.findUniqueOrThrow({ where: { id } })).toEqual(historicalRow)
    })

    it('does not announce or pay an amount an older release approved without a confirmation', async () => {
      const order = await historical()
      const asked = await askReturn(order.id, [{ productId: D.a, quantity: 1 }])
      await prisma.returnRequest.update({ where: { id: asked.body.returnId }, data: { status: 'approved', refundAmount: 12.35 } })
      auth.user = staff
      expect((await routes.notify.POST(send('/api/admin/returns/notify', { returnId: asked.body.returnId }))).status).toBe(409)
      expect(returnLetters()).toEqual([])
      auth.user = buyer
      expect((await decide(asked.body.returnId, 'refunded')).body.error).toBe('refund_confirmation_required')
      expect((await decide(asked.body.returnId, 'refunded', { confirmedRefundAmount: 8.03, reason: 'Price after the discount' })).body.return.refundAmount).toBe(8.03)
    })

    it('blocks the money, not the goods, after an overpaid earlier return', async () => {
      await sale({ targetBrands: [`Disc ${tag}`] })
      const order = await place(ALL)
      const first = await askReturn(order.id, [{ productId: D.a, quantity: 1 }])
      await decide(first.body.returnId, 'refunded')
      await prisma.returnRequest.update({ where: { id: first.body.returnId }, data: { refundAmount: 12.35 } })
      const second = await askReturn(order.id, [{ productId: D.b, quantity: 1 }])
      expect(await decide(second.body.returnId, 'approved')).toMatchObject({ status: 409, body: { error: 'refund_blocked', refund: { blocked: 'over_refunded', refundedBefore: 12.35 } } })
      expect(await stockOf(D.b)).toBe(99)
      expect((await decide(second.body.returnId, 'approved', { withoutRefund: true })).body.return.refundAmount).toBe(0)
      expect(await stockOf(D.b)).toBe(100)
      expect((await decide(second.body.returnId, 'refunded')).body.error).toBe('refund_blocked')
    })

    it('takes goods of an unpaid order back without money and pays only once it is paid', async () => {
      const order = await place(ALL)
      await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: 'unpaid' } })
      const asked = await askReturn(order.id, [{ productId: D.b, quantity: 1 }])
      expect(asked.body.refundAmount).toBe(0)
      expect((await decide(asked.body.returnId, 'refunded')).body).toMatchObject({ error: 'refund_blocked', refund: { blocked: 'order_not_paid' } })
      expect((await decide(asked.body.returnId, 'approved', { withoutRefund: true })).body.return.refundAmount).toBe(0)
      expect(await stockOf(D.b)).toBe(100)
      await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: 'paid' } })
      expect((await decide(asked.body.returnId, 'refunded')).body.return.refundAmount).toBe(9.99)
      expect(await stockOf(D.b)).toBe(100)
    })

    it('never pays a return on top of a full refund recorded at the same moment', async () => {
      const full = async (orderId: string) => {
        const request = new NextRequest('http://localhost/api/admin/orders/full-refund', {
          method: 'POST', headers: { origin: 'http://localhost' }, body: JSON.stringify({ orderId, confirmMoneyReturned: true, reason: 'Synthetic full refund' }),
        })
        return (await routes.fullRefund.POST(request)).status
      }
      for (let round = 0; round < 4; round += 1) {
        const order = await place([{ id: D.b, quantity: 1 }])
        const asked = await askReturn(order.id, [{ productId: D.b, quantity: 1 }])
        expect((await decide(asked.body.returnId, 'approved')).status).toBe(200)
        auth.user = staff
        const payout = () => routes.decision.PATCH(send(`/api/returns/${asked.body.returnId}`, { status: 'refunded' }, 'PATCH'), { params: Promise.resolve({ id: asked.body.returnId }) })
        const [refundStatus, payoutResponse] = round % 2 ? await Promise.all([full(order.id), payout()]) : (await Promise.all([payout(), full(order.id)])).reverse() as [number, Response]
        expect(refundStatus).toBe(200)
        const row = await prisma.returnRequest.findUniqueOrThrow({ where: { id: asked.body.returnId } })
        // Whichever took the order first; a payout after the full refund is refused.
        expect([payoutResponse.status, row.status]).toEqual(payoutResponse.status === 200 ? [200, 'refunded'] : [409, 'approved'])
        auth.user = buyer
        const late = await decide(asked.body.returnId, 'refunded')
        expect(late.body.error ?? late.body.return.status).toBe(payoutResponse.status === 200 ? 'refunded' : 'refund_blocked')
      }
    })

    it('decides concurrent returns and a repeated decision within the payment and the stock', async () => {
      await sale({ targetBrands: [`Disc ${tag}`] })
      const order = await place(ALL)
      const asked: string[] = []
      for (const productId of [D.a, D.b, D.a, D.c]) asked.push((await askReturn(order.id, [{ productId, quantity: 1 }])).body.returnId)
      auth.user = staff
      const approve = (id: string) => routes.decision.PATCH(send(`/api/returns/${id}`, { status: 'approved' }, 'PATCH'), { params: Promise.resolve({ id }) })
      const results = await Promise.all([...asked, asked[0], asked[1]].map(approve))
      auth.user = buyer
      expect(results.every(({ status }) => status === 200)).toBe(true)
      const rows = await prisma.returnRequest.findMany({ where: { orderId: order.id } })
      expect(rows.reduce((sum, row) => sum + cents(row.refundAmount), 0)).toBe(cents(order.total) - cents(order.delivery))
      expect(cents(rows.find((row) => row.id === asked[1])?.refundAmount)).toBe(999)
      expect(await Promise.all([D.a, D.b, D.c].map(stockOf))).toEqual([100, 100, 100])
    })

    it('lets two corrections share only what is left', async () => {
      const order = await historical()
      const paid = cents(order.total) - cents(order.delivery)
      const first = await askReturn(order.id, [{ productId: D.a, quantity: 2 }])
      const second = await askReturn(order.id, [{ productId: D.c, quantity: 1 }])
      const extra = { confirmedRefundAmount: paid / 100, reason: 'Synthetic correction' }
      const results = await Promise.all([decide(first.body.returnId, 'approved', extra), decide(second.body.returnId, 'approved', extra)])
      expect(results.map(({ status }) => status).sort()).toEqual([200, 409])
      expect(results.find(({ status }) => status === 409)?.body).toMatchObject({ error: 'refund_exceeds_remaining', refund: { remaining: 0 } })
    })
  })
})
