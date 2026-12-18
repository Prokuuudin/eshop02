import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import type { Prisma } from '@/generated/prisma/client'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { getAbcAnalysis, getCohorts, getPromoAnalytics, getSalesBreakdown, type AbcInput } from './analytics-metrics'
import { getOrderMetrics, getSalesAnalytics, type Db } from './dashboard-metrics'

// Real SQL on an in-memory PostgreSQL. Only the columns the metrics read, typed as in prisma/schema.prisma.
let pg: PGlite
const db = {
  $queryRaw: (query: Prisma.Sql) => pg.query(query.text, query.values as unknown[]).then((result) => result.rows),
} as unknown as Db

// 18 December, 10:00 in Riga (UTC+2).
const NOW = new Date('2026-12-18T08:00:00Z')

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(`
    CREATE TABLE "Order" (id text PRIMARY KEY, "createdAt" timestamp(3) NOT NULL, items jsonb NOT NULL, subtotal numeric(12,2) NOT NULL, discount numeric(12,2) NOT NULL,
      delivery numeric(12,2) NOT NULL, "bonusSpent" double precision, total numeric(12,2) NOT NULL, "promoCode" text, "paymentMethod" text NOT NULL, "paymentProvider" text,
      "paymentStatus" text NOT NULL, email text NOT NULL, "userId" text);
    CREATE TABLE "OrderStatusRecord" ("orderId" text PRIMARY KEY, status text NOT NULL);
    CREATE TABLE "ReturnRequest" (id serial PRIMARY KEY, "orderId" text NOT NULL, status text NOT NULL, items jsonb NOT NULL);
    CREATE TABLE "User" (id text PRIMARY KEY, email text NOT NULL);
  `)
}, 60_000)
afterAll(async () => { await pg.close() })
beforeEach(async () => { await pg.exec('TRUNCATE "Order", "OrderStatusRecord", "ReturnRequest", "User"') })

type Line = { id: string; price: number; quantity: number; title?: string; brand?: string; category?: string }
type OrderInput = {
  id: string; at?: string; items?: Line[]; discount?: number; delivery?: number; points?: number | null; total?: number; promo?: string | null
  method?: string; provider?: string | null; pay?: string; email?: string; user?: string | null; status?: string
}
/** Items, discount, points and delivery give the total unless the test sets one. */
async function order({ id, at = '2026-12-18T07:00:00', items = [{ id: 'p0', price: 10, quantity: 1 }], discount = 0, delivery = 0, points = null, total, promo = null, method = 'bank', provider = 'manual', pay = 'paid', email = `${id}@example.invalid`, user = null, status }: OrderInput): Promise<void> {
  const goods = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  await pg.query('INSERT INTO "Order" VALUES ($1, $2::timestamp, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)',
    [id, at, JSON.stringify(items.map((item) => ({ title: `T ${item.id}`, ...item }))), goods.toFixed(2), discount, delivery, points,
      total ?? (goods - discount + delivery - (points ?? 0) / 100).toFixed(2), promo, method, provider, pay, email, user])
  if (status) await pg.query('INSERT INTO "OrderStatusRecord" VALUES ($1, $2)', [id, status])
}
async function returned(orderId: string, productId: string, quantity: number, status = 'refunded'): Promise<void> {
  await pg.query('INSERT INTO "ReturnRequest" ("orderId", status, items) VALUES ($1, $2, $3::jsonb)', [orderId, status, JSON.stringify([{ productId, quantity }])])
}
const line = (id: string, price: number, quantity: number, extra: Partial<Line> = {}): Line => ({ id, price, quantity, brand: 'Acme', category: 'hair', ...extra })

/** One order of every kind that no sales figure may include, all with a promo code. */
async function excludedOrders(at?: string): Promise<void> {
  const big = { at, items: [line('excluded', 1000, 50)], promo: 'EXCLUDED', user: 'excluded' }
  await order({ ...big, id: 'legacy', method: 'Payments.PaySera', provider: null })
  await order({ ...big, id: 'legacy-unknown', method: 'unknown', provider: null })
  await order({ ...big, id: 'cancelled', status: 'cancelled' })
  await order({ ...big, id: 'unpaid', pay: 'unpaid' })
  await order({ ...big, id: 'refunded', pay: 'refunded' })
}
const cents = (value: number): number => Math.round(value * 100)
const sum = (rows: { goodsValue: number }[]): number => rows.reduce((total, row) => total + cents(row.goodsValue), 0)
const units = (rows: { qty: number }[]): number => rows.reduce((total, row) => total + row.qty, 0)

describe('getSalesBreakdown', () => {
  it('takes every figure from the paid orders of the new shop', async () => {
    await excludedOrders()
    await order({ id: 'a', items: [line('p0', 10, 2), line('p1', 5, 1)] })

    const breakdown = await getSalesBreakdown(30, db, NOW)

    // Orders: placed and not cancelled, so the unpaid and the refunded one are in, as on the dashboard.
    expect(breakdown).toMatchObject({ orderCount: 3, paidOrderCount: 1, revenue: 25, avgOrderValue: 25, goodsValue: 25, itemsSold: 3, uniqueProducts: 2 })
    expect(breakdown.topProductsByValue.map((row) => row.id)).toEqual(['p0', 'p1'])
  })

  it('tells the goods value from revenue and explains the difference to the cent', async () => {
    await order({ id: 'a', items: [line('p0', 33.35, 2), line('p1', 10.1, 1)], discount: 14.8, delivery: 4, points: 500 })
    await order({ id: 'b', items: [line('p0', 33.35, 1)], delivery: 2, points: 1500 })

    const { goodsValue, discounts, points, delivery, other, revenue } = await getSalesBreakdown(30, db, NOW)

    expect({ goodsValue, discounts, points, delivery, other, revenue }).toEqual({ goodsValue: 110.15, discounts: 14.8, points: 20, delivery: 6, other: 0, revenue: 81.35 })
    expect(cents(goodsValue) - cents(discounts) - cents(points) + cents(delivery) + cents(other)).toBe(cents(revenue))
  })

  it('reports a part of the total that the known components do not explain', async () => {
    await order({ id: 'net-priced', items: [line('p0', 100, 1)], total: 121 })
    expect(await getSalesBreakdown(30, db, NOW)).toMatchObject({ goodsValue: 100, revenue: 121, other: 21 })
  })

  it.each([7, 30, 90, null])('equals the dashboard formulas for the period %s', async (days) => {
    await excludedOrders()
    await order({ id: 'a', items: [line('p0', 10.1, 3), line('p1', 2, 1, { brand: 'Other', category: 'nails' })], discount: 1, delivery: 3 })
    await order({ id: 'six-days', at: '2026-12-11T22:00:00', items: [line('p0', 10.1, 1)] })
    await order({ id: 'seven-days', at: '2026-12-11T21:59:59', items: [line('p2', 4, 1)] })
    await order({ id: 'old', at: '2026-10-01T10:00:00', items: [line('p3', 9, 1)] })
    await returned('a', 'p0', 2)

    const [breakdown, sales] = await Promise.all([getSalesBreakdown(days, db, NOW), getSalesAnalytics(days, db, NOW)])

    for (const key of ['orderCount', 'paidOrderCount', 'revenue', 'avgOrderValue', 'partialReturnOrderCount'] as const) expect(breakdown[key], key).toBe(sales[key])
    expect(breakdown.categorySummary).toEqual(sales.topCategories.map(({ revenue, ...row }) => ({ ...row, goodsValue: revenue })))
    expect(breakdown.topProductsByValue.map(({ id, qty, goodsValue }) => [id, qty, goodsValue])).toEqual(sales.topProducts.map(({ id, qty, revenue }) => [id, qty, revenue]))
    if (days === null) expect(breakdown.itemsSold).toBe((await getOrderMetrics(7, db, NOW)).itemsSold)
  })

  it('counts every line once: products, brands, categories and months add up to the same base', async () => {
    // The same product in two lines, under another category in a later order, and lines without brand or category.
    await order({ id: 'a', items: [line('p0', 10, 1), line('p0', 10, 2), line('p1', 3.33, 3, { brand: 'Other', category: 'nails' })] })
    await order({ id: 'b', at: '2026-11-25T10:00:00', items: [line('p0', 10, 1, { category: 'face' }), line('p2', 1, 1, { brand: '', category: undefined })] })
    await returned('a', 'p0', 1, 'completed')

    const breakdown = await getSalesBreakdown(90, db, NOW)

    for (const rows of [breakdown.topProductsByValue, breakdown.topBrandsByValue, breakdown.categorySummary, breakdown.categoryTrend]) {
      expect(sum(rows)).toBe(cents(breakdown.goodsValue))
      expect(units(rows)).toBe(breakdown.itemsSold)
    }
    expect(breakdown.categorySummary.map((row) => row.cat)).toEqual(['hair', 'face', 'nails', '—'])
    expect(breakdown.topBrandsByValue.map((row) => row.brand)).toEqual(['Acme', 'Other', '—'])
    expect(breakdown.uniqueProducts).toBe(3)
  })

  it('deducts returned units but not their money, and drops fully returned goods from the sold products', async () => {
    await order({ id: 'a', items: [line('back', 50, 1), line('kept', 5, 3)] })
    await returned('a', 'back', 1)
    await returned('a', 'kept', 1, 'pending')

    const breakdown = await getSalesBreakdown(30, db, NOW)

    expect(breakdown).toMatchObject({ itemsSold: 3, uniqueProducts: 1, goodsValue: 65, revenue: 65, partialReturnOrderCount: 1 })
    expect(breakdown.topProductsByQty.map((row) => row.id)).toEqual(['kept'])
    expect(breakdown.topProductsByValue.map((row) => [row.id, row.qty])).toEqual([['back', 0], ['kept', 3]])
  })

  it('ranks by value and by units separately and keeps shades apart from the parent', async () => {
    await order({ id: 'a', items: [line('shade-1', 9, 1), line('shade-2', 2, 4), ...Array.from({ length: 10 }, (_, i) => line(`x${i}`, 1, 1))] })
    const breakdown = await getSalesBreakdown(30, db, NOW)
    expect(breakdown.topProductsByValue.slice(0, 3).map((row) => row.id)).toEqual(['shade-1', 'shade-2', 'x0'])
    expect(breakdown.topProductsByQty.slice(0, 2).map((row) => row.id)).toEqual(['shade-2', 'shade-1'])
    expect([breakdown.topProductsByValue.length, breakdown.topProductsByQty.length, breakdown.uniqueProducts]).toEqual([10, 10, 12])
  })

  it('puts an order into the Riga month and day', async () => {
    await order({ id: 'november', at: '2026-11-30T21:59:59' })
    await order({ id: 'december', at: '2026-11-30T22:00:00' })
    expect((await getSalesBreakdown(90, db, NOW)).categoryTrend.map((row) => row.month)).toEqual(['2026-11', '2026-12'])
  })

  it('returns zeroes and empty lists for an empty shop', async () => {
    expect(await getSalesBreakdown(null, db, NOW)).toEqual({
      orderCount: 0, paidOrderCount: 0, revenue: 0, avgOrderValue: 0, partialReturnOrderCount: 0, goodsValue: 0, discounts: 0, points: 0, delivery: 0, other: 0,
      itemsSold: 0, uniqueProducts: 0, topProductsByValue: [], topProductsByQty: [], topBrandsByValue: [], topBrandsByQty: [], categorySummary: [], categoryTrend: [],
    })
  })
})

describe('getAbcAnalysis', () => {
  const abc = (input: Partial<AbcInput> = {}, now = NOW) => getAbcAnalysis({ period: 'all', grade: null, xyz: null, search: '', limit: 100, offset: 0, ...input }, db, now)
  const grades = (result: Awaited<ReturnType<typeof abc>>) => result.rows.map((row) => `${row.id}:${row.grade}`)

  it('grades by the share before the product, with the 80% and 95% borders', async () => {
    await excludedOrders()
    await order({ id: 'a', items: [line('p1', 50, 1), line('p2', 30, 1), line('p3', 10, 1), line('p4', 5, 1), line('p5', 3, 1), line('p6', 2, 1)] })

    const result = await abc()

    // The share before p3 is exactly 80%, before p5 exactly 95%.
    expect(grades(result)).toEqual(['p1:A', 'p2:A', 'p3:B', 'p4:B', 'p5:C', 'p6:C'])
    expect(result.rows.map((row) => row.share)).toEqual([0.5, 0.3, 0.1, 0.05, 0.03, 0.02])
    expect(result.rows.map((row) => row.cumShare)).toEqual([0.5, 0.8, 0.9, 0.95, 0.98, 1])
    expect(result.summary).toEqual({ A: { count: 2, goodsValue: 80 }, B: { count: 2, goodsValue: 15 }, C: { count: 2, goodsValue: 5 } })
    expect(result).toMatchObject({ total: 6, paidOrderCount: 1 })
  })

  it('shares its base with the products and categories section', async () => {
    await order({ id: 'a', items: [line('p0', 10.1, 3), line('p1', 2, 1)], discount: 5, delivery: 3 })
    await returned('a', 'p0', 1)
    const [result, breakdown] = await Promise.all([abc({ period: '30d' }), getSalesBreakdown(30, db, NOW)])
    expect(sum(result.rows)).toBe(cents(breakdown.goodsValue))
    expect(units(result.rows)).toBe(breakdown.itemsSold)
  })

  it('keeps shades as separate products', async () => {
    await order({ id: 'a', items: [line('shade-1', 10, 1), line('shade-2', 10, 1)] })
    expect((await abc()).rows.map((row) => row.id)).toEqual(['shade-1', 'shade-2'])
  })

  it('filters and pages without changing the grades, and searches literally', async () => {
    await order({ id: 'a', items: [line('p1', 80, 1, { title: 'Mask 100%' }), line('p2', 15, 1, { brand: 'Zeta' }), line('p3', 5, 1)] })
    expect(grades(await abc({ grade: 'B' }))).toEqual(['p2:B'])
    expect(grades(await abc({ search: 'zeta' }))).toEqual(['p2:B'])
    expect(grades(await abc({ search: '%' }))).toEqual(['p1:A'])
    const page = await abc({ limit: 1, offset: 1 })
    expect([grades(page), page.total]).toEqual([['p2:B'], 3])
    expect(page.summary.A.count).toBe(1)
  })

  it('limits the period by Riga days', async () => {
    await order({ id: 'inside', at: '2026-11-18T22:00:00', items: [line('in', 1, 1)] })
    await order({ id: 'outside', at: '2026-11-18T21:59:59', items: [line('out', 1, 1)] })
    expect((await abc({ period: '30d' })).rows.map((row) => row.id)).toEqual(['in'])
    expect((await abc({ period: '90d' })).total).toBe(2)
  })

  it('gives no XYZ group while the sales history does not cover the window', async () => {
    // Bought every day, but the shop has been selling for 25 days only.
    for (let day = 0; day < 25; day++) await order({ id: `d${day}`, at: new Date(Date.UTC(2026, 10, 23 + day, 10)).toISOString().slice(0, 19), items: [line('p0', 1, 2), line('p1', 1, 1)] })
    for (const [period, bucket, buckets, availableFrom] of [['30d', 'day', 30, '2026-12-23'], ['90d', 'week', 13, '2027-02-22'], ['365d', 'month', 12, '2027-12-01'], ['all', 'month', 12, '2027-12-01']] as const) {
      const result = await abc({ period })
      expect(result.xyz, period).toEqual({ status: 'history', bucket, buckets, minOrders: buckets, historyStart: '2026-11-23', availableFrom, classified: 0, unclassified: 2 })
      expect(result.rows.map((row) => [row.xyzGrade, row.variationCoeff])).toEqual([[null, null], [null, null]])
      expect(result.matrix).toEqual({})
    }
  })

  it('opens the window on the very day it is covered', async () => {
    for (let day = 0; day < 30; day++) await order({ id: `d${day}`, at: new Date(Date.UTC(2026, 10, 23 + day, 10)).toISOString().slice(0, 19), items: [line('p0', 1, 2)] })
    expect((await abc({ period: '30d' }, new Date('2026-12-22T21:59:59Z'))).xyz.status).toBe('history')
    const opened = await abc({ period: '30d' }, new Date('2026-12-22T22:00:00Z'))
    expect(opened.xyz).toMatchObject({ status: 'ready', classified: 1 })
    expect(opened.rows[0]).toMatchObject({ xyzGrade: 'X', variationCoeff: 0 })
  })

  it('does not call a product Z for lack of observations in a covered window', async () => {
    await order({ id: 'start', at: '2025-01-10T10:00:00', items: [line('p0', 1, 1)] })
    for (let i = 0; i < 11; i++) await order({ id: `o${i}`, at: '2026-11-10T10:00:00', items: [line('p0', 1, 1)] })
    const few = await abc()
    expect(few.xyz).toMatchObject({ status: 'observations', classified: 0, unclassified: 1 })
    expect(few.rows[0].xyzGrade).toBeNull()

    // The twelfth order makes one per month on average: now the uneven demand is an observation.
    await order({ id: 'twelfth', at: '2026-11-11T10:00:00', items: [line('p0', 1, 1)] })
    const enough = await abc()
    expect(enough.xyz).toMatchObject({ status: 'ready', classified: 1 })
    expect(enough.rows[0].xyzGrade).toBe('Z')
  })

  it('separates X, Y and Z by the variation over complete months, returns deducted', async () => {
    await order({ id: 'start', at: '2025-01-10T10:00:00', items: [line('start', 1, 1)] })
    for (let month = 0; month < 12; month++) {
      const at = new Date(Date.UTC(2025, 11 + month, 10)).toISOString().slice(0, 19)
      await order({ id: `m${month}`, at, items: [line('x', 4, 10), line('y', 2, month % 2 ? 12 : 8), line('z', 1, month % 2 ? 19 : 1), line('back', 0.5, month === 0 ? 100 : 10)] })
    }
    await returned('m0', 'back', 90)
    // The running month is not complete and must not move the groups.
    await order({ id: 'now', items: [line('x', 4, 500)] })

    const result = await abc()

    expect(Object.fromEntries(result.rows.map((row) => [row.id, row.xyzGrade]))).toEqual({ x: 'X', y: 'Y', z: 'Z', back: 'X', start: null })
    expect(result.rows.find((row) => row.id === 'y')?.variationCoeff).toBe(0.2)
    expect(result.xyz).toMatchObject({ status: 'ready', classified: 4, unclassified: 1 })
    expect(Object.values(result.matrix).reduce((total, cell) => total + cell.count, 0)).toBe(4)
    expect((await abc({ xyz: 'Y' })).rows.map((row) => row.id)).toEqual(['y'])
  })

  it('answers an empty shop', async () => {
    expect(await abc()).toMatchObject({ rows: [], total: 0, paidOrderCount: 0, summary: { A: { count: 0, goodsValue: 0 } }, xyz: { status: 'history', historyStart: null, availableFrom: null } })
  })
})

describe('getCohorts', () => {
  const months = (result: Awaited<ReturnType<typeof getCohorts>>) => result.cohorts.map((cohort) => [cohort.month, cohort.size])
  const counts = (result: Awaited<ReturnType<typeof getCohorts>>, month: string) => result.cohorts.find((cohort) => cohort.month === month)?.cells.map((cell) => cell.count)

  it('starts a buyer with the first paid order in the new shop', async () => {
    await excludedOrders('2026-09-05T10:00:00')
    // Bought in the old shop, then placed an unpaid and a cancelled order before the first paid one.
    const buyer = { user: 'u1', email: 'u1@example.invalid' }
    await order({ ...buyer, id: 'old', at: '2025-05-05T10:00:00', method: 'Payments.PaySera', provider: null })
    await order({ ...buyer, id: 'unpaid-first', at: '2026-09-05T10:00:00', pay: 'unpaid' })
    await order({ ...buyer, id: 'cancelled-first', at: '2026-09-06T10:00:00', status: 'cancelled' })
    await order({ ...buyer, id: 'first', at: '2026-10-05T10:00:00' })
    await order({ ...buyer, id: 'second', at: '2026-11-05T10:00:00' })

    const result = await getCohorts(12, db, NOW)

    expect(months(result)).toEqual([['2026-10', 1], ['2026-11', 0], ['2026-12', 0]])
    expect(counts(result, '2026-10')).toEqual([1, 1, 0])
  })

  it('looks for the first order before the report months, so an old buyer is not a new one', async () => {
    await order({ id: 'a1', at: '2026-03-05T10:00:00', user: 'old' })
    await order({ id: 'a2', at: '2026-11-05T10:00:00', user: 'old' })
    await order({ id: 'b1', at: '2026-11-06T10:00:00', user: 'new' })
    expect(months(await getCohorts(6, db, NOW))).toEqual([['2026-11', 1], ['2026-12', 0]])
    expect(months(await getCohorts(12, db, NOW))[0]).toEqual(['2026-03', 1])
  })

  it('knows a buyer by the account, then by the normalized e-mail', async () => {
    await pg.query(`INSERT INTO "User" VALUES ('u1', 'Main@Example.invalid')`)
    // After an account merge the orders share the account but keep different e-mails.
    await order({ id: 'a', at: '2026-10-01T10:00:00', user: 'u1', email: 'before-merge@example.invalid' })
    await order({ id: 'b', at: '2026-10-02T10:00:00', user: 'u1', email: 'typed-at-checkout@example.invalid' })
    // Without an account: the address of an existing account, then one address written in two ways.
    await order({ id: 'c', at: '2026-10-03T10:00:00', email: ' main@example.INVALID ' })
    await order({ id: 'd', at: '2026-10-04T10:00:00', email: 'Guest@example.invalid' })
    await order({ id: 'e', at: '2026-11-04T10:00:00', email: 'guest@example.invalid ' })
    await order({ id: 'nobody', at: '2026-10-05T10:00:00', email: '' })

    const result = await getCohorts(12, db, NOW)
    expect(months(result)[0]).toEqual(['2026-10', 2])
    expect(counts(result, '2026-10')).toEqual([2, 1, 0])
  })

  it('keeps the running month out of retention and tells zero from no data', async () => {
    await order({ id: 'a', at: '2026-10-05T10:00:00', user: 'a' })
    await order({ id: 'b', at: '2026-11-05T10:00:00', user: 'b' })
    await order({ id: 'b2', at: '2026-12-05T10:00:00', user: 'b' })

    const result = await getCohorts(12, db, NOW)

    // October could return in November and did not; November returned, but December is not over.
    expect(result.summary.m1).toEqual({ rate: 0, returned: 0, buyers: 1 })
    expect(result.summary.m3).toEqual({ rate: null, returned: 0, buyers: 0 })
    expect(result.cohorts.find((cohort) => cohort.month === '2026-11')?.cells).toEqual([{ offset: 0, count: 1, complete: true }, { offset: 1, count: 1, complete: false }])
    expect(result.cohorts.at(-1)).toMatchObject({ month: '2026-12', complete: false })
  })

  it('weights retention by the buyers of the cohorts that had the time to return', async () => {
    for (const user of ['a', 'b', 'c']) await order({ id: user, at: '2026-08-05T10:00:00', user })
    await order({ id: 'd', at: '2026-09-05T10:00:00', user: 'd' })
    await order({ id: 'a2', at: '2026-09-06T10:00:00', user: 'a' })
    await order({ id: 'a3', at: '2026-09-07T10:00:00', user: 'a' })
    await order({ id: 'b2', at: '2026-11-07T10:00:00', user: 'b' })
    const { summary } = await getCohorts(12, db, NOW)
    expect(summary.m1).toEqual({ rate: 25, returned: 1, buyers: 4 })
    expect(summary.m3).toEqual({ rate: 33.3, returned: 1, buyers: 3 })
    expect(summary.m6.rate).toBeNull()
  })

  it('compares adjacent complete months for growth, an empty month as zero', async () => {
    await order({ id: 'start', at: '2026-08-31T21:30:00', user: 'start' }) // 1 September in Riga
    for (const user of ['a', 'b']) await order({ id: user, at: '2026-10-05T10:00:00', user })
    expect((await getCohorts(12, db, NOW)).summary.growth).toEqual({ rate: -100, latestMonth: '2026-11', latest: 0, previousMonth: '2026-10', previous: 2 })

    for (const user of ['c', 'd', 'e']) await order({ id: user, at: '2026-11-05T10:00:00', user })
    await order({ id: 'running', user: 'running' })
    expect((await getCohorts(12, db, NOW)).summary.growth.rate).toBe(50)
  })

  it('gives no growth against the partial first month of sales or against nobody', async () => {
    await order({ id: 'a', at: '2026-10-23T10:00:00', user: 'a' })
    await order({ id: 'b', at: '2026-11-05T10:00:00', user: 'b' })
    expect((await getCohorts(12, db, NOW)).summary.growth).toMatchObject({ rate: null, latest: 1, previous: 1 })
    // A month later November is the previous month: full, but December is compared with one buyer.
    expect((await getCohorts(12, db, new Date('2027-01-15T10:00:00Z'))).summary.growth).toMatchObject({ rate: -100, previousMonth: '2026-11' })
    expect((await getCohorts(12, db, new Date('2027-02-15T10:00:00Z'))).summary.growth).toMatchObject({ rate: null, previous: 0 })
  })

  it('splits months at midnight in Riga', async () => {
    await order({ id: 'november', at: '2026-11-30T21:59:59', user: 'a' })
    await order({ id: 'december', at: '2026-11-30T22:00:00', user: 'b' })
    expect(months(await getCohorts(12, db, NOW))).toEqual([['2026-11', 1], ['2026-12', 1]])
    expect((await getCohorts(12, db, new Date('2026-12-31T22:00:00Z'))).currentMonth).toBe('2027-01')
  })

  it('answers a shop without paid orders', async () => {
    await order({ id: 'unpaid', pay: 'unpaid' })
    expect(await getCohorts(12, db, NOW)).toMatchObject({ currentMonth: '2026-12', cohorts: [], summary: { m1: { rate: null }, growth: { rate: null } } })
  })
})

describe('getPromoAnalytics', () => {
  it('counts codes, money and the share over the same paid orders', async () => {
    await excludedOrders()
    await order({ id: 'a', items: [line('p0', 50, 2)], discount: 10, delivery: 5, promo: ' save10 ' })
    await order({ id: 'b', items: [line('p0', 20, 1)], discount: 4, points: 100, promo: 'SAVE10' })
    await order({ id: 'c', items: [line('p1', 30, 1)], discount: 3, promo: 'OTHER' })
    await order({ id: 'campaign', items: [line('p1', 30, 1)], discount: 15 })

    const promo = await getPromoAnalytics(30, db, NOW)

    expect(promo).toMatchObject({
      paidOrderCount: 4, promoOrderCount: 3, promoOrderShare: 75, promoRevenue: 137, avgOrderValue: 45.67,
      // 17 of 150 goods value; the mean of 10%, 20% and 10%.
      discounts: 17, discountShareOfGoods: 11.3, avgDiscountPercent: 13.3,
    })
    expect(promo.codes).toEqual([
      { code: 'SAVE10', orderCount: 2, discounts: 14, revenue: 110, avgOrderValue: 55 },
      { code: 'OTHER', orderCount: 1, discounts: 3, revenue: 27, avgOrderValue: 27 },
    ])
  })

  it('shows the units of the promo orders by category without splitting the discount', async () => {
    await order({ id: 'a', items: [line('p0', 50, 3), line('p1', 5, 1, { category: 'nails' })], discount: 10, promo: 'SAVE10' })
    await order({ id: 'no-code', items: [line('p0', 50, 9)] })
    await returned('a', 'p0', 1)
    expect((await getPromoAnalytics(30, db, NOW)).categories).toEqual([{ cat: 'hair', qty: 2 }, { cat: 'nails', qty: 1 }])
  })

  it('lists the latest paid orders with a code and respects the Riga day', async () => {
    await order({ id: 'inside', at: '2026-12-11T22:00:00', promo: 'A', discount: 1 })
    await order({ id: 'outside', at: '2026-12-11T21:59:59', promo: 'A', discount: 1 })
    await order({ id: 'latest', at: '2026-12-18T07:30:00', promo: 'b', discount: 2 })
    const promo = await getPromoAnalytics(7, db, NOW)
    expect(promo.recentOrders).toEqual([
      { id: 'latest', email: 'latest@example.invalid', promoCode: 'B', discount: 2, total: 8, createdAt: '2026-12-18T07:30:00.000Z' },
      { id: 'inside', email: 'inside@example.invalid', promoCode: 'A', discount: 1, total: 9, createdAt: '2026-12-11T22:00:00.000Z' },
    ])
    expect((await getPromoAnalytics(null, db, NOW)).promoOrderCount).toBe(3)
  })

  it('returns zeroes when no code was used', async () => {
    await order({ id: 'a' })
    expect(await getPromoAnalytics(30, db, NOW)).toEqual({
      paidOrderCount: 1, promoOrderCount: 0, promoOrderShare: 0, promoRevenue: 0, avgOrderValue: 0, discounts: 0, discountShareOfGoods: 0, avgDiscountPercent: 0,
      codes: [], categories: [], recentOrders: [],
    })
  })
})
