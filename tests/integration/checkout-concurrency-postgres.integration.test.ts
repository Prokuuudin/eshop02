import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'
import { GRINS_CHECKOUT_GATE_KEY as GATE_KEY } from '@/lib/grins-import-maintenance'
import type { ServerUser } from '@/lib/server-auth'

// Orders placed at the same moment through the real route handlers on PostgreSQL: customers never
// lose an order to a taken number, and a repeated request gets its first order back without
// spending points, stock, a promo code or a payment twice. Synthetic data only. Run against a
// disposable DB:
//   ALLOW_CHECKOUT_DB_TESTS=isolated-postgres DATABASE_URL=postgresql://…@127.0.0.1:…/… \
//     npx vitest run --config vitest.integration.config.ts tests/integration/checkout-concurrency-postgres.integration.test.ts
// CI runs it in the `account-merge-postgres` job against a postgres service container.
const suite = process.env.ALLOW_CHECKOUT_DB_TESTS === 'isolated-postgres' ? describe : describe.skip

const tag = randomUUID().slice(0, 8)
// Read once per request before its first await, so every request keeps its own caller.
const auth = vi.hoisted(() => ({ user: null as unknown }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/server-auth', () => ({ getServerUser: async () => auth.user }))
vi.mock('@/lib/api-helpers', () => ({
  authenticateRequest: async () => ({ authenticated: true, user: { ...(auth.user as ServerUser), apiAccess: true, companyBound: true } }),
  parsePagination: () => ({ page: 1, limit: 20, offset: 0 }),
  errorResponse: (error: string, status = 400) => NextResponse.json({ error }, { status }),
  successResponse: (data: object, status = 200) => NextResponse.json(data, { status }),
}))
vi.mock('@/lib/rate-limit', async (original) => ({ ...await original<object>(), checkRateLimit: async () => ({ limited: false }) }))
const mail = vi.hoisted(() => ({ send: vi.fn(async (..._args: unknown[]) => undefined) }))
vi.mock('@/lib/mailer', () => ({ sendEmail: mail.send }))
vi.mock('@/lib/order-admin-notification-dispatch', () => ({ scheduleImmediateAdminOrderNotification: () => undefined }))

suite('checkout under concurrency on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let shop: typeof import('@/app/api/orders/route')
  let partner: typeof import('@/app/api/v1/orders/route')
  let previousGate: { value: unknown } | null = null
  const P = { a: `co-${tag}-a`, b: `co-${tag}-b`, erp: `co-${tag}-erp` }
  const STOCK = 1000

  beforeAll(async () => {
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'checkout concurrency integration tests')
    // ERP-managed products write StockAllocation rows only with the ledger switched on.
    vi.stubEnv('GRINS_STOCK_LEDGER_ENABLED', 'true')
    vi.stubEnv('PAYSERA_CHECKOUT_ENABLED', 'true')
    for (const name of ['PAYSERA_CLIENT_ID', 'PAYSERA_CLIENT_SECRET', 'PAYSERA_PROJECT_ID']) vi.stubEnv(name, 'synthetic')
    ;({ prisma } = await import('@/lib/prisma'))
    shop = await import('@/app/api/orders/route')
    partner = await import('@/app/api/v1/orders/route')
    previousGate = await prisma.keyValueSetting.findUnique({ where: { key: GATE_KEY }, select: { value: true } })
    await prisma.keyValueSetting.upsert({
      where: { key: GATE_KEY }, create: { key: GATE_KEY, value: { checkoutClosed: false } }, update: { value: { checkoutClosed: false } },
    })
    for (const id of Object.values(P)) {
      await prisma.product.create({ data: {
        id, title: `Synthetic ${id}`, brand: `Checkout ${tag}`, price: 10, category: 'hair', isActive: true, stock: STOCK, image: '/placeholder.png',
        ...(id === P.erp ? { externalId: `SYN-${id}`, grinsStock: STOCK } : {}),
        images: [], badges: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [], technicalSpecs: {},
      } })
    }
  })

  beforeEach(() => mail.send.mockClear())

  afterEach(async () => {
    vi.unstubAllGlobals()
    const users = (await prisma.user.findMany({ where: { id: { contains: tag } }, select: { id: true } })).map(({ id }) => id)
    const ids = (await prisma.order.findMany({ where: { OR: [{ userId: { in: users } }, { companyId: { contains: tag } }] }, select: { id: true } })).map(({ id }) => id)
    await prisma.orderNotificationOutbox.deleteMany({ where: { orderId: { in: ids } } })
    await prisma.stockAllocation.deleteMany({ where: { orderId: { in: ids } } })
    await prisma.promoCode.deleteMany({ where: { id: { contains: tag } } })
    await prisma.order.deleteMany({ where: { id: { in: ids } } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await prisma.product.updateMany({ where: { id: { in: [P.a, P.b] } }, data: { stock: STOCK } })
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('hairshop.stock_ledger_write', 'on', true)`
      await tx.product.update({ where: { id: P.erp }, data: { stock: STOCK } })
    })
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (!prisma) return
    await prisma.product.deleteMany({ where: { id: { in: Object.values(P) } } })
    if (previousGate) await prisma.keyValueSetting.update({ where: { key: GATE_KEY }, data: { value: previousGate.value as object } })
    else await prisma.keyValueSetting.deleteMany({ where: { key: GATE_KEY } })
    await prisma.$disconnect()
  })

  let customers = 0
  const customer = async (patch: { bonusPoints?: number; companyId?: string } = {}): Promise<ServerUser> => {
    const id = `co-${tag}-u${++customers}`
    const { bonusPoints = 0, companyId } = patch
    await prisma.user.create({ data: { id, email: `${id}@example.invalid`, passwordHash: 'x', platformRole: 'customer', bonusPoints, updatedAt: new Date() } })
    return {
      id, email: `${id}@example.invalid`, platformRole: 'customer', approvalRequired: false, auditLoggingEnabled: false,
      bonusPoints, mustChangePassword: false, createdAt: new Date().toISOString(), ...(companyId ? { companyId } : {}),
    }
  }
  const several = (count: number) => Promise.all(Array.from({ length: count }, () => customer()))
  const promo = async (patch: object) => {
    const code = `CO${tag}${randomUUID().slice(0, 4)}`.toUpperCase()
    await prisma.promoCode.create({ data: { id: `co-${tag}-${code}`, code, discount: 10, discountType: 'percentage', active: true, ...patch } })
    return code
  }

  type Line = { id: string; quantity: number }
  type Answer = { status: number; body: { orderId?: string; error?: string; idempotent?: boolean; paymentUrl?: string } }
  const post = async (handler: (req: NextRequest) => Promise<Response>, caller: ServerUser, key: string | undefined, body: object): Promise<Answer> => {
    auth.user = caller
    const pending = handler(new NextRequest('http://localhost/api', { method: 'POST', headers: key ? { 'idempotency-key': key } : {}, body: JSON.stringify(body) }))
    const response = await pending
    return { status: response.status, body: await response.json() }
  }
  const buy = (caller: ServerUser, key: string | undefined, extra: object = {}, items: Line[] = [{ id: P.a, quantity: 1 }]) => post(shop.POST, caller, key, { order: {
    firstName: 'Synthetic', lastName: 'Buyer', email: caller.email, phone: '+37120000000', country: 'LV', deliveryMethod: 'pickup', pickupStoreId: 'riga-office',
    paymentMethod: 'bank', language: 'ru', legalDetails: { customerType: 'individual' }, items, ...extra,
  } })
  const key = () => `checkout-${randomUUID()}`
  const times = <T>(count: number, run: (index: number) => Promise<T>) => Promise.all(Array.from({ length: count }, (_, index) => run(index)))
  const ordersOf = (caller: ServerUser) => prisma.order.findMany({ where: { userId: caller.id } })
  const stockOf = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).stock
  const refusals = (answers: Answer[]) => answers.filter(({ status }) => status !== 200).map(({ status, body }) => `${status} ${body.error}`)

  describe('different customers', () => {
    it.each([6, 20])('all get their order when %i of them order at once', async (count) => {
      const buyers = await several(count)
      const answers = await times(count, (index) => buy(buyers[index], key(), {}, [{ id: P.a, quantity: 1 }, { id: P.erp, quantity: 2 }]))
      expect(refusals(answers)).toEqual([])

      const ids = answers.map(({ body }) => Number(body.orderId)).sort((a, b) => a - b)
      expect(ids).toEqual(Array.from({ length: count }, (_, index) => ids[0] + index))
      for (const [index, buyer] of buyers.entries()) {
        expect((await ordersOf(buyer)).map(({ id }) => id)).toEqual([answers[index].body.orderId])
      }
      const orderIds = ids.map(String)
      expect([await stockOf(P.a), await stockOf(P.erp)]).toEqual([STOCK - count, STOCK - 2 * count])
      expect(await prisma.stockAllocation.count({ where: { orderId: { in: orderIds }, quantity: 2, status: 'committed' } })).toBe(count)
      expect(await prisma.orderNotificationOutbox.count({ where: { orderId: { in: orderIds } } })).toBe(count)
    }, 60_000)

    it('do not block each other in a deadlock over the same products in another order', async () => {
      const buyers = await several(20)
      const lines = [P.a, P.b, P.erp].map((id) => ({ id, quantity: 1 }))
      const answers = await times(20, (index) => buy(buyers[index], key(), {}, index % 2 ? lines : [...lines].reverse()))
      expect(refusals(answers)).toEqual([])
      expect(await stockOf(P.b)).toBe(STOCK - 20)
    }, 60_000)

    it('do not wait for an order that is itself waiting for a busy product', async () => {
      const [first, second] = await several(2)
      let release = () => {}
      const released = new Promise<void>((resolve) => { release = resolve })
      let locked = () => {}
      const isLocked = new Promise<void>((resolve) => { locked = resolve })
      const holder = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${P.a} FOR UPDATE`
        locked()
        await released
      }, { timeout: 30_000 })
      await isLocked
      const waiting = buy(first, key(), {}, [{ id: P.a, quantity: 1 }])
      try {
        await vi.waitFor(async () => {
          const [{ blocked }] = await prisma.$queryRaw<Array<{ blocked: number }>>`SELECT count(*)::int AS blocked FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
          expect(blocked).toBe(1)
        }, { timeout: 5_000, interval: 25 })
        const other = await Promise.race([
          buy(second, key(), {}, [{ id: P.b, quantity: 1 }]),
          new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 3_000)),
        ])
        expect(other).toMatchObject({ status: 200 })
      } finally {
        release()
        await holder
      }
      expect((await waiting).status).toBe(200)
    }, 60_000)

    it('share one last promo use and one last unit without overselling', async () => {
      const code = await promo({ maxUses: 1 })
      const buyers = await several(4)
      const answers = await times(4, (index) => buy(buyers[index], key(), { promoCode: code, expectedTotal: 9 }))
      expect(answers.filter(({ status }) => status === 200)).toHaveLength(1)
      expect(await prisma.promoCode.findFirstOrThrow({ where: { code } })).toMatchObject({ usedCount: 1 })

      await prisma.product.update({ where: { id: P.b }, data: { stock: 1 } })
      const last = await times(4, (index) => buy(buyers[index], key(), {}, [{ id: P.b, quantity: 1 }]))
      expect(refusals(last)).toEqual(Array(3).fill('409 insufficient_stock'))
      expect(await stockOf(P.b)).toBe(0)
    }, 60_000)
  })

  describe('a repeated request of one customer', () => {
    /** Five at once and one more after the first has been answered. */
    const repeat = async (send: () => Promise<Answer>) => [...await times(5, send), await send()]
    const expectOneOrder = async (caller: ServerUser, answers: Answer[]) => {
      expect(refusals(answers)).toEqual([])
      const orders = await ordersOf(caller)
      expect(orders).toHaveLength(1)
      expect(new Set(answers.map(({ body }) => body.orderId))).toEqual(new Set([orders[0].id]))
      expect(answers.filter(({ body }) => !body.idempotent)).toHaveLength(1)
      expect(await prisma.orderNotificationOutbox.count({ where: { orderId: orders[0].id } })).toBe(1)
      expect(mail.send).toHaveBeenCalledTimes(1)
      return orders[0]
    }

    it('spends the bonus points and the stock once, also when the points cover one order only', async () => {
      const buyer = await customer({ bonusPoints: 500 })
      const once = key()
      const order = await expectOneOrder(buyer, await repeat(() => buy(buyer, once, { bonusSpent: 500 }, [{ id: P.erp, quantity: 1 }])))
      expect(Number(order.total)).toBe(5)
      expect((await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } })).bonusPoints).toBe(0)
      expect(await prisma.bonusTransaction.findMany({ where: { userId: buyer.id }, select: { type: true, points: true, orderId: true } }))
        .toEqual([{ type: 'order_spend', points: -500, orderId: order.id }])
      expect(await stockOf(P.erp)).toBe(STOCK - 1)
      expect(await prisma.stockAllocation.count({ where: { orderId: order.id } })).toBe(1)
    }, 60_000)

    it('uses a promo code once and still answers with the order that used it', async () => {
      const buyer = await customer()
      const code = await promo({ perUserLimit: 1, maxUses: 1 })
      const once = key()
      const order = await expectOneOrder(buyer, await repeat(() => buy(buyer, once, { promoCode: code, expectedTotal: 9 })))
      expect(Number(order.total)).toBe(9)
      expect(await prisma.promoCode.findFirstOrThrow({ where: { code }, include: { redemptions: true } }))
        .toMatchObject({ usedCount: 1, redemptions: [{ orderId: order.id }] })
    }, 60_000)

    it('answers with the order that took the last unit', async () => {
      const buyer = await customer()
      await prisma.product.update({ where: { id: P.b }, data: { stock: 1 } })
      const once = key()
      await expectOneOrder(buyer, await repeat(() => buy(buyer, once, {}, [{ id: P.b, quantity: 1 }])))
      expect(await stockOf(P.b)).toBe(0)
    }, 60_000)

    it('creates one payment', async () => {
      const buyer = await customer()
      const gateway = { order: undefined as undefined | Record<string, unknown>, created: 0, links: 0 }
      vi.stubGlobal('fetch', async (input: string, init: { method: string; body?: string }) => {
        const url = new URL(input)
        const json = (value: object) => new Response(JSON.stringify(value))
        if (init.body?.startsWith('grant_type')) return json({ access_token: 't', expires_in: 3600 })
        const body = init.body ? JSON.parse(init.body) : undefined
        if (body?.purchase?.reference) {
          gateway.created += 1
          gateway.order = { id: 'pay-1', status: 'pending_payment', amount_paid: 0, reference: body.purchase.reference, amount: body.purchase.amount, currency: 'EUR' }
          return json({ order_id: 'pay-1' })
        }
        if (body) { gateway.links += 1; return json({ payment_URL: 'https://pay.invalid/1' }) }
        if (url.searchParams.has('order_id')) {
          return json({ items: [{ order_id: 'pay-1', status: 'active', amount: gateway.order?.amount, currency: 'EUR', expired_at: Date.now(), link: { url: 'https://pay.invalid/1' } }] })
        }
        return json(url.searchParams.has('q') ? { items: gateway.order ? [gateway.order] : [] } : gateway.order!)
      })
      const once = key()
      const answers = await repeat(() => buy(buyer, once, { paymentMethod: 'paysera' }))
      const order = await expectOneOrder(buyer, answers)
      expect(order.paymentSessionId).toBe('pay-1')
      expect(answers.map(({ body }) => body.paymentUrl)).toEqual(Array(6).fill('https://pay.invalid/1'))
      expect(gateway).toMatchObject({ created: 1, links: 1 })
    }, 60_000)
  })

  describe('an idempotency key', () => {
    it('is refused for another order instead of answering with the first one', async () => {
      const buyer = await customer()
      const once = key()
      const first = await buy(buyer, once)
      expect(first.status).toBe(200)
      for (const [extra, items] of [
        [{}, [{ id: P.a, quantity: 2 }]], [{}, [{ id: P.b, quantity: 1 }]], [{}, [{ id: P.a, quantity: 1 }, { id: P.b, quantity: 1 }]], [{ paymentMethod: 'cash' }, undefined],
      ] as Array<[object, Line[] | undefined]>) {
        expect(await buy(buyer, once, extra, items)).toEqual({ status: 409, body: { error: 'idempotency_key_reused' } })
      }
      expect((await ordersOf(buyer)).map(({ id }) => id)).toEqual([first.body.orderId])
    }, 60_000)

    it('belongs to its customer: the same key of another one makes another order', async () => {
      const [first, second] = await several(2)
      const shared = key()
      const answers = [await buy(first, shared), await buy(second, shared)]
      expect(refusals(answers)).toEqual([])
      expect(answers[1].body.idempotent).toBeUndefined()
      expect(answers[1].body.orderId).not.toBe(answers[0].body.orderId)
    }, 60_000)

    it('never shows an order that now belongs to somebody else', async () => {
      const [buyer, other] = await several(2)
      const once = key()
      const { body } = await buy(buyer, once)
      await prisma.order.update({ where: { id: body.orderId }, data: { userId: other.id } })
      expect(await buy(buyer, once)).toEqual({ status: 409, body: { error: 'idempotency_key_reused' } })
    }, 60_000)

    it('works for every user of one company in the partner API, with the same checks', async () => {
      const [first, colleague] = [await customer({ companyId: `co-${tag}` }), await customer({ companyId: `co-${tag}` })]
      const once = key()
      const send = (caller: ServerUser, quantity: number) => post(partner.POST, caller, once, {
        items: [{ productId: P.a, quantity }], deliveryMethod: 'pickup', pickupStoreId: 'riga-office', address: { country: 'LV' },
      })
      const created = await send(first, 1)
      expect(created.status, JSON.stringify(created.body)).toBe(201)
      expect(await send(colleague, 1)).toMatchObject({ status: 200, body: { orderId: created.body.orderId, idempotent: true } })
      expect(await send(first, 3)).toMatchObject({ status: 409, body: { error: 'idempotency_key_reused' } })
      expect(await stockOf(P.a)).toBe(STOCK - 1)
    }, 60_000)

    it('keeps two different orders of one customer from spending the same points', async () => {
      const buyer = await customer({ bonusPoints: 500 })
      const answers = await times(2, () => buy(buyer, key(), { bonusSpent: 500, expectedTotal: 5 }))
      expect(answers.filter(({ status }) => status === 200)).toHaveLength(1)
      expect((await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } })).bonusPoints).toBe(0)
    }, 60_000)
  })

  describe('parallel partner API orders of one company', () => {
    const company = (name: string) => customer({ companyId: `co-${tag}-${name}` })
    const order = (caller: ServerUser, promoCode: string, index: number) => post(partner.POST, caller, key(), {
      items: [{ productId: P.a, quantity: 1 }], deliveryMethod: 'pickup', pickupStoreId: 'riga-office', address: { country: 'LV' }, promoCode, email: `buyer${index}@example.invalid`,
    })
    const discounted = async (caller: ServerUser) => (await prisma.order.findMany({ where: { companyId: caller.companyId }, select: { total: true } })).filter(({ total }) => Number(total) === 9).length

    it.each([1, 3])('use a code limited to %i per customer no more often, and no order is lost', async (limit) => {
      const [first, second] = [await company(`a${limit}`), await company(`b${limit}`)]
      const code = await promo({ perUserLimit: limit })
      const answers = await times(12, (index) => order(index % 2 ? first : second, code, index))
      expect(answers.map(({ status }) => status)).toEqual(Array(12).fill(201))
      expect([await discounted(first), await discounted(second)]).toEqual([limit, limit])
      expect(await prisma.promoCode.findFirstOrThrow({ where: { code }, include: { redemptions: true } })).toMatchObject({ usedCount: 2 * limit, redemptions: { length: 2 * limit } })
    }, 60_000)

    it('take one first-order discount, also with two different codes', async () => {
      const caller = await company('first')
      const codes = [await promo({ firstOrderOnly: true }), await promo({ firstOrderOnly: true })]
      const answers = await times(8, (index) => order(caller, codes[index % 2], index))
      expect(answers.map(({ status }) => status)).toEqual(Array(8).fill(201))
      expect(await discounted(caller)).toBe(1)
    }, 60_000)

    it('are refused when the company takes the last use on the site between their pricing and their claim', async () => {
      const caller = await company('site')
      const code = await promo({ perUserLimit: 1 })
      const { id: promoCodeId } = await prisma.promoCode.findFirstOrThrow({ where: { code } })
      const siteOrder = `co-${tag}-site-order`
      let finish = () => {}
      const finished = new Promise<void>((resolve) => { finish = resolve })
      let claimed = () => {}
      const isClaimed = new Promise<void>((resolve) => { claimed = resolve })
      // What the site checkout does: it takes the code first and commits its order later.
      const site = prisma.$transaction(async (tx) => {
        await tx.promoCode.update({ where: { id: promoCodeId }, data: { usedCount: { increment: 1 } } })
        claimed()
        await finished
        await tx.order.create({ data: {
          id: siteOrder, createdAt: new Date(), items: [], subtotal: 10, tax: 0, delivery: 0, total: 9, discount: 1, deliveryMethod: 'pickup', paymentMethod: 'bank',
          firstName: 'Synthetic', lastName: 'Colleague', email: 'colleague@example.invalid', phone: '', address: '', city: '', userId: caller.id, companyId: caller.companyId,
        } })
        await tx.promoCodeRedemption.create({ data: { promoCodeId, orderId: siteOrder, userId: caller.id, email: 'colleague@example.invalid', discount: 1 } })
      }, { timeout: 30_000 })
      await isClaimed
      const waiting = order(caller, code, 0)
      try {
        await vi.waitFor(async () => {
          const [{ blocked }] = await prisma.$queryRaw<Array<{ blocked: number }>>`SELECT count(*)::int AS blocked FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
          expect(blocked).toBe(1)
        }, { timeout: 5_000, interval: 25 })
      } finally {
        finish()
        await site
      }
      expect(await waiting).toEqual({ status: 409, body: { error: 'promo_code_usage_limit' } })
      expect(await prisma.promoCode.findFirstOrThrow({ where: { code } })).toMatchObject({ usedCount: 1 })
      expect(await stockOf(P.a)).toBe(STOCK)
    }, 60_000)
  })
})
