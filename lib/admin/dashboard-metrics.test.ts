import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import type { Prisma } from '@/generated/prisma/client'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { getCustomerMetrics, getOrderMetrics, getSalesAnalytics, getStockList, getStockMetrics, getStockReport } from './dashboard-metrics'

// Real SQL on an in-memory PostgreSQL. Only the columns the metrics read, typed as in prisma/schema.prisma.
let pg: PGlite
const db = {
  $queryRaw: (query: Prisma.Sql) => pg.query(query.text, query.values as unknown[]).then((result) => result.rows),
} as unknown as Parameters<typeof getStockMetrics>[0]

// 18 December, 10:00 in Riga (UTC+2).
const NOW = new Date('2026-12-18T08:00:00Z')

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(`
    CREATE TABLE "Order" (id text PRIMARY KEY, "createdAt" timestamp(3) NOT NULL, items jsonb NOT NULL, total numeric(12,2) NOT NULL,
      "paymentMethod" text NOT NULL, "paymentProvider" text, "paymentStatus" text NOT NULL DEFAULT 'unpaid', email text NOT NULL,
      "userId" text, "promoCode" text, subtotal numeric(12,2) NOT NULL DEFAULT 0, discount numeric(12,2) NOT NULL DEFAULT 0, delivery numeric(12,2) NOT NULL DEFAULT 0, "bonusSpent" double precision);
    CREATE TABLE "OrderStatusRecord" ("orderId" text PRIMARY KEY, status text NOT NULL);
    CREATE TABLE "ReturnRequest" (id text PRIMARY KEY, "orderId" text NOT NULL, status text NOT NULL, items jsonb NOT NULL, "refundAmount" numeric(12,2) NOT NULL);
    CREATE TABLE "User" (id text PRIMARY KEY, "platformRole" text NOT NULL DEFAULT 'customer', "teamRole" text, "superAdmin" boolean NOT NULL DEFAULT false,
      "cardNumber" text, "mustChangePassword" boolean NOT NULL DEFAULT false, "privacyAcknowledgedAt" timestamp(3), "createdAt" timestamp(3) NOT NULL, "updatedAt" timestamp(3) NOT NULL);
    CREATE TABLE "InvitationToken" (id serial PRIMARY KEY, "userId" text NOT NULL, status text NOT NULL, "acceptedAt" timestamp(3));
    CREATE TABLE "Product" (id text PRIMARY KEY, stock int NOT NULL, "isActive" boolean NOT NULL DEFAULT true, "isDeleted" boolean NOT NULL DEFAULT false,
      "externalId" text, "technicalSpecs" jsonb, title text NOT NULL DEFAULT 'Product', brand text NOT NULL DEFAULT 'Brand', category text NOT NULL DEFAULT 'hair',
      sku text, price numeric(12,2) NOT NULL DEFAULT 10);
  `)
}, 60_000)
afterAll(async () => { await pg.close() })
beforeEach(async () => {
  await pg.exec('TRUNCATE "Order", "OrderStatusRecord", "ReturnRequest", "User", "InvitationToken", "Product"')
})

type OrderInput = { id: string; at?: string; total?: number; pay?: string; status?: string; quantities?: number[]; method?: string; provider?: string | null; email?: string; items?: Record<string, unknown>[] }
async function order({ id, at = '2026-12-18T07:00:00', total = 10, pay = 'paid', status, quantities = [1], method = 'bank', provider = 'manual', email = `${id}@example.invalid`, items = quantities.map((quantity, index) => ({ id: `p${index}`, price: 1, quantity })) }: OrderInput): Promise<void> {
  await pg.query('INSERT INTO "Order" VALUES ($1, $2::timestamp, $3::jsonb, $4, $5, $6, $7, $8)', [id, at, JSON.stringify(items), total, method, provider, pay, email])
  if (status) await pg.query('INSERT INTO "OrderStatusRecord" VALUES ($1, $2)', [id, status])
}
async function returned(orderId: string, status: string, quantity: number): Promise<void> {
  await pg.query('INSERT INTO "ReturnRequest" VALUES ($1, $2, $3, $4::jsonb, 5)', [`${orderId}-${status}`, orderId, status, JSON.stringify([{ productId: 'p0', quantity }])])
}

describe('getOrderMetrics', () => {
  it('counts orders without cancelled ones and without nopCommerce history', async () => {
    await order({ id: 'new' , pay: 'unpaid' })
    await order({ id: 'shipped', status: 'shipped' })
    await order({ id: 'cancelled', status: 'cancelled', pay: 'unpaid' })
    await order({ id: 'legacy', method: 'Payments.PaySera', provider: null })

    const metrics = await getOrderMetrics(30, db, NOW)

    expect(metrics.orderCount).toBe(2)
    expect(metrics.totalOrderCount).toBe(3)
    expect(metrics.todayOrderCount).toBe(2)
    expect(metrics.statusCounts).toEqual({ pending: 1, confirmed: 0, shipped: 1, delivered: 0, cancelled: 1 })
  })

  it('takes revenue, average and units only from paid orders that are neither cancelled nor refunded', async () => {
    await order({ id: 'a', total: 24.95, quantities: [2, 1] })
    await order({ id: 'b', total: 21.86, quantities: [4] })
    for (const pay of ['unpaid', 'pending', 'failed', 'refunded']) await order({ id: pay, pay, total: 1000, quantities: [50] })
    await order({ id: 'paid-cancelled', status: 'cancelled', total: 1000, quantities: [50] })
    await order({ id: 'legacy', method: 'unknown', provider: null, total: 1000, quantities: [50] })

    const metrics = await getOrderMetrics(30, db, NOW)

    expect(metrics.paidOrderCount).toBe(2)
    expect(metrics.revenue).toBe(46.81)
    expect(metrics.avgOrderValue).toBe(23.41)
    expect(metrics.itemsSold).toBe(7)
    expect(metrics.last7DaysRevenue).toBe(46.81)
  })

  it('deducts returned units but only flags a partial return, whose paid-out amount is not stored', async () => {
    await order({ id: 'a', total: 30, quantities: [5] })
    await returned('a', 'refunded', 2)
    await order({ id: 'b', total: 10, quantities: [3] })
    for (const status of ['pending', 'approved', 'rejected']) await returned('b', status, 1)
    await order({ id: 'c', total: 99, pay: 'refunded', quantities: [4] })
    await returned('c', 'refunded', 1)

    const metrics = await getOrderMetrics(30, db, NOW)

    expect(metrics.itemsSold).toBe(6)
    expect(metrics.revenue).toBe(40)
    expect(metrics.partialReturnOrderCount).toBe(1)
  })

  it('splits days at midnight in Riga and lists the days without sales', async () => {
    await order({ id: 'before-midnight', at: '2026-12-16T21:59:59', total: 1 })
    await order({ id: 'after-midnight', at: '2026-12-16T22:00:00', total: 2 })
    await order({ id: 'yesterday-late', at: '2026-12-17T21:59:59', total: 4 })
    await order({ id: 'unpaid', at: '2026-12-15T10:00:00', total: 50, pay: 'unpaid' })

    const metrics = await getOrderMetrics(7, db, NOW)

    expect(metrics.todayOrderCount).toBe(0)
    expect(metrics.chart).toEqual([
      { date: '2026-12-12', revenue: 0, orderCount: 0 },
      { date: '2026-12-13', revenue: 0, orderCount: 0 },
      { date: '2026-12-14', revenue: 0, orderCount: 0 },
      { date: '2026-12-15', revenue: 0, orderCount: 0 },
      { date: '2026-12-16', revenue: 1, orderCount: 1 },
      { date: '2026-12-17', revenue: 6, orderCount: 2 },
      { date: '2026-12-18', revenue: 0, orderCount: 0 },
    ])
  })

  it('starts the 7-day window at midnight in Riga, also in summer time', async () => {
    await order({ id: 'outside', at: '2026-07-11T20:59:59', total: 1 })
    await order({ id: 'inside', at: '2026-07-11T21:00:00', total: 2 })

    const metrics = await getOrderMetrics(90, db, new Date('2026-07-18T08:00:00Z'))

    expect(metrics.last7DaysRevenue).toBe(2)
    expect(metrics.chart).toHaveLength(90)
  })

  it('splits revenue into today, yesterday and the calendar month at midnight in Riga', async () => {
    // Powers of two, so every sum tells which orders are in it.
    await order({ id: 'before-month', at: '2026-11-30T21:59:59', total: 1 })
    await order({ id: 'month-start', at: '2026-11-30T22:00:00', total: 2 })
    await order({ id: 'before-yesterday', at: '2026-12-16T21:59:59', total: 4 })
    await order({ id: 'yesterday-start', at: '2026-12-16T22:00:00', total: 8 })
    await order({ id: 'yesterday-end', at: '2026-12-17T21:59:59', total: 16 })
    await order({ id: 'today-start', at: '2026-12-17T22:00:00', total: 32 })
    for (const pay of ['unpaid', 'refunded']) await order({ id: pay, pay, total: 1000 })
    await order({ id: 'cancelled', status: 'cancelled', total: 1000 })
    await order({ id: 'legacy', method: 'Payments.PaySera', provider: null, total: 1000 })

    expect(await getOrderMetrics(7, db, NOW)).toMatchObject({
      todayRevenue: 32, yesterdayRevenue: 24, last7DaysRevenue: 60, monthRevenue: 62, last30Days: { revenue: 63 }, revenue: 63,
    })
  })

  it('takes yesterday from the previous month and year on 1 January, while UTC is still in December', async () => {
    await order({ id: 'yesterday', at: '2026-12-31T21:59:59', total: 1 })
    await order({ id: 'today', at: '2026-12-31T22:00:00', total: 2 })

    const metrics = await getOrderMetrics(7, db, new Date('2026-12-31T22:30:00Z'))

    expect(metrics).toMatchObject({ todayRevenue: 2, yesterdayRevenue: 1, monthRevenue: 2, last7DaysRevenue: 3 })
  })

  it('counts orders, average, units and partial returns of the last 30 days apart from all time', async () => {
    await order({ id: 'outside', at: '2026-11-18T21:59:59', total: 100, quantities: [9] })
    await order({ id: 'inside', at: '2026-11-18T22:00:00', total: 24.95, quantities: [2, 1] })
    await order({ id: 'today', total: 21.86, quantities: [4] })
    await order({ id: 'unpaid', pay: 'unpaid', total: 1000, quantities: [50] })
    await order({ id: 'cancelled', status: 'cancelled', total: 1000, quantities: [50] })
    await returned('outside', 'refunded', 2)
    await returned('inside', 'completed', 1)

    // The chart period does not change the 30 days of the tiles.
    for (const chartDays of [7, 30, 90]) {
      const metrics = await getOrderMetrics(chartDays, db, NOW)
      expect(metrics.last30Days).toEqual({ orderCount: 3, paidOrderCount: 2, revenue: 46.81, avgOrderValue: 23.41, itemsSold: 6, partialReturnOrderCount: 1 })
      expect(metrics).toMatchObject({ orderCount: 4, paidOrderCount: 3, revenue: 146.81, itemsSold: 13, partialReturnOrderCount: 2 })
    }
  })

  it('returns zeroes for an empty shop', async () => {
    expect(await getOrderMetrics(7, db, NOW)).toMatchObject({ orderCount: 0, revenue: 0, avgOrderValue: 0, itemsSold: 0, last7DaysRevenue: 0, partialReturnOrderCount: 0,
      todayRevenue: 0, yesterdayRevenue: 0, monthRevenue: 0, last30Days: { orderCount: 0, paidOrderCount: 0, revenue: 0, avgOrderValue: 0, itemsSold: 0, partialReturnOrderCount: 0 } })
  })
})

describe('getSalesAnalytics', () => {
  /** Every kind of order on both sides of the period borders. */
  async function mixedOrders(): Promise<void> {
    await order({ id: 'today', total: 24.95, quantities: [2, 1], email: 'a@example.invalid' })
    await order({ id: 'six-days-ago', at: '2026-12-11T22:00:00', total: 21.86, quantities: [4], email: 'a@example.invalid' })
    await order({ id: 'seven-days-ago', at: '2026-12-11T21:59:59', total: 7, email: 'b@example.invalid' })
    await order({ id: 'old', at: '2026-10-20T10:00:00', total: 100, email: 'c@example.invalid' })
    await order({ id: 'unpaid', pay: 'unpaid', total: 1000, quantities: [50] })
    await order({ id: 'refunded', pay: 'refunded', total: 1000, quantities: [50] })
    await order({ id: 'cancelled', status: 'cancelled', total: 1000, quantities: [50] })
    await order({ id: 'legacy', method: 'Payments.PaySera', provider: null, total: 1000, quantities: [50] })
    await returned('today', 'refunded', 1)
  }

  it('shows the figures of the dashboards for the same period', async () => {
    await mixedOrders()
    const [dashboard, week, all] = await Promise.all([getOrderMetrics(7, db, NOW), getSalesAnalytics(7, db, NOW), getSalesAnalytics(null, db, NOW)])

    expect(week.revenue).toBe(46.81)
    expect(week.revenue).toBe(dashboard.last7DaysRevenue)
    expect(week.chart).toEqual(dashboard.chart)
    const month = await getSalesAnalytics(30, db, NOW)
    for (const key of ['orderCount', 'paidOrderCount', 'revenue', 'avgOrderValue', 'partialReturnOrderCount'] as const) expect(month[key], key).toBe(dashboard.last30Days[key])
    expect(month.topCategories.reduce((sum, row) => sum + row.qty, 0)).toBe(dashboard.last30Days.itemsSold)
    for (const key of ['orderCount', 'paidOrderCount', 'revenue', 'avgOrderValue', 'partialReturnOrderCount'] as const) expect(all[key], key).toBe(dashboard[key])
    expect(all.topCategories.reduce((sum, row) => sum + row.qty, 0)).toBe(dashboard.itemsSold)
  })

  it.each([7, 30, 90])('draws the same %i days as the dashboard chart, and they add up to the revenue', async (days) => {
    await mixedOrders()
    const [dashboard, sales] = await Promise.all([getOrderMetrics(days, db, NOW), getSalesAnalytics(days, db, NOW)])
    expect(sales.chart).toEqual(dashboard.chart)
    expect(sales.chart).toHaveLength(days)
    expect(sales.chart.reduce((sum, day) => sum + Math.round(day.revenue * 100), 0)).toBe(Math.round(sales.revenue * 100))
    expect(sales.chart.reduce((sum, day) => sum + day.orderCount, 0)).toBe(sales.paidOrderCount)
  })

  it('counts orders without cancelled ones, but averages and buyers over the paid ones', async () => {
    await mixedOrders()
    expect(await getSalesAnalytics(7, db, NOW)).toMatchObject({ orderCount: 4, paidOrderCount: 2, avgOrderValue: 23.41, uniqueCustomers: 1, partialReturnOrderCount: 1 })
  })

  it('runs the whole-time chart from the first paid order to today', async () => {
    await order({ id: 'unpaid-first', at: '2026-12-01T10:00:00', pay: 'unpaid' })
    await order({ id: 'first', at: '2026-12-15T22:30:00', total: 5 })
    expect((await getSalesAnalytics(null, db, NOW)).chart).toEqual([
      { date: '2026-12-16', revenue: 5, orderCount: 1 },
      { date: '2026-12-17', revenue: 0, orderCount: 0 },
      { date: '2026-12-18', revenue: 0, orderCount: 0 },
    ])
  })

  it('ranks products and categories by paid order lines, with returned units deducted from quantities only', async () => {
    const line = (id: string, category: string | undefined, price: number, quantity: number) => ({ id, title: `T ${id}`, category, price, quantity })
    await order({ id: 'a', items: [line('p0', 'hair', 10.1, 3), line('p1', 'nails', 2, 1)] })
    await order({ id: 'b', items: [line('p0', 'hair', 10.1, 1), line('p2', undefined, 1, 1)] })
    await order({ id: 'c', pay: 'unpaid', items: [line('p3', 'face', 500, 9)] })
    await returned('a', 'completed', 2)

    const sales = await getSalesAnalytics(30, db, NOW)

    expect(sales.topProducts).toEqual([
      { id: 'p0', title: 'T p0', qty: 2, revenue: 40.4 },
      { id: 'p1', title: 'T p1', qty: 1, revenue: 2 },
      { id: 'p2', title: 'T p2', qty: 1, revenue: 1 },
    ])
    expect(sales.topCategories).toEqual([{ cat: 'hair', qty: 2, revenue: 40.4 }, { cat: 'nails', qty: 1, revenue: 2 }, { cat: '—', qty: 1, revenue: 1 }])
  })

  it('returns zeroes and no days for an empty shop', async () => {
    expect(await getSalesAnalytics(null, db, NOW)).toEqual({ orderCount: 0, paidOrderCount: 0, revenue: 0, avgOrderValue: 0, uniqueCustomers: 0, partialReturnOrderCount: 0, chart: [], topProducts: [], topCategories: [] })
  })
})

describe('getCustomerMetrics', () => {
  type UserInput = { id: string; role?: string; team?: string | null; card?: string | null; dormant?: boolean; privacy?: string | null; created?: string; accepted?: string[] }
  async function user({ id, role = 'customer', team = null, card = id, dormant = false, privacy = null, created = '2020-01-01', accepted = [] }: UserInput): Promise<void> {
    await pg.query('INSERT INTO "User" VALUES ($1, $2, $3, false, $4, $5, $6::timestamp, $7::timestamp, $8::timestamp)', [id, role, team, card, dormant, privacy, created, '2026-12-18'])
    for (const at of accepted) await pg.query('INSERT INTO "InvitationToken" ("userId", status, "acceptedAt") VALUES ($1, $2, $3::timestamp)', [id, 'accepted', at])
  }

  it('ignores imported accounts that were never activated, however recent', async () => {
    await user({ id: 'imported', dormant: true, created: '2026-12-17T19:32:00' })
    // An approved application stores the date of the application before the account is activated.
    await user({ id: 'approved', dormant: true, privacy: '2026-12-17T10:00:00', created: '2026-12-17T10:00:00' })
    expect(await getCustomerMetrics(db, NOW)).toEqual({ activated: 0, newLast7Days: 0, activationDateUnknown: 0 })
  })

  it('dates a customer by the first accepted invitation, not by creation, privacy date or update', async () => {
    await user({ id: 'old-account', created: '2016-01-01', accepted: ['2026-12-14T10:00:00'] })
    await user({ id: 're-activated', created: '2026-12-16', accepted: ['2026-11-01T10:00:00', '2026-12-15T10:00:00'] })
    await user({ id: 'no-date', created: '2026-12-16', privacy: '2026-12-16T10:00:00' })
    expect(await getCustomerMetrics(db, NOW)).toEqual({ activated: 3, newLast7Days: 1, activationDateUnknown: 1 })
  })

  it('starts the 7-day window at midnight in Riga', async () => {
    await user({ id: 'outside', accepted: ['2026-12-11T21:59:59'] })
    await user({ id: 'inside', accepted: ['2026-12-11T22:00:00'] })
    expect((await getCustomerMetrics(db, NOW)).newLast7Days).toBe(1)
  })

  it('leaves out staff and accounts without a client card, which cannot sign in as customers', async () => {
    await user({ id: 'admin', role: 'admin', accepted: ['2026-12-15'] })
    await user({ id: 'manager', team: 'manager', accepted: ['2026-12-15'] })
    await user({ id: 'no-card', card: null })
    await user({ id: 'company-owner', team: 'admin', accepted: ['2026-12-15'] })
    expect(await getCustomerMetrics(db, NOW)).toEqual({ activated: 1, newLast7Days: 1, activationDateUnknown: 0 })
  })
})

type ProductInput = { stock: number; active?: boolean; deleted?: boolean; linked?: boolean; specs?: Record<string, string>; title?: string; brand?: string; sku?: string }
async function product(id: string, { stock, active = true, deleted = false, linked = true, specs, title = id, brand = 'Brand', sku }: ProductInput): Promise<void> {
  await pg.query('INSERT INTO "Product" (id, stock, "isActive", "isDeleted", "externalId", "technicalSpecs", title, brand, sku) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)',
    [id, stock, active, deleted, linked ? `erp-${id}` : null, specs ? JSON.stringify(specs) : null, title, brand, sku ?? null])
}

describe('getStockMetrics', () => {
  it('separates zero stock from 1-5 units among active products only', async () => {
    await product('zero', { stock: 0 })
    await product('one', { stock: 1 })
    await product('five', { stock: 5 })
    await product('six', { stock: 6 })
    await product('hidden', { stock: 0, active: false })
    await product('deleted', { stock: 3, deleted: true })
    expect(await getStockMetrics(db)).toEqual({ outOfStock: 1, lowStock: 2, unconfirmedLow: 0 })
  })

  it('keeps conditional stock of products without a GrinS link apart', async () => {
    await product('conditional', { stock: 10000, linked: false })
    await product('old-default', { stock: 5, linked: false })
    await product('unlinked-zero', { stock: 0, linked: false })
    expect(await getStockMetrics(db)).toEqual({ outOfStock: 0, lowStock: 0, unconfirmedLow: 2 })
  })

  it('counts the shades of a variant product, never the parent card', async () => {
    await product('parent', { stock: 0, linked: false })
    await product('linked-parent', { stock: 0 })
    await product('shade-1', { stock: 0, specs: { __variantParentId: 'parent' } })
    await product('shade-2', { stock: 4, specs: { __variantParentId: 'parent' } })
    await product('shade-3', { stock: 9, specs: { __variantParentId: 'linked-parent' } })
    expect(await getStockMetrics(db)).toEqual({ outOfStock: 1, lowStock: 1, unconfirmedLow: 0 })
  })
})

describe('stock list and report', () => {
  const list = (input: Partial<Parameters<typeof getStockList>[0]> = {}) =>
    getStockList({ group: 'low', threshold: 5, search: '', linkedOnly: false, limit: 50, offset: 0, ...input }, db)
  const ids = (result: { products: { id: string }[] }) => result.products.map((row) => row.id)

  beforeEach(async () => {
    await product('negative', { stock: -1 })
    await product('zero', { stock: 0 })
    await product('one', { stock: 1, title: 'Shampoo 100% care', brand: 'Acme', sku: 'SKU_1' })
    await product('five', { stock: 5 })
    await product('six', { stock: 6 })
    await product('hidden-zero', { stock: 0, active: false })
    await product('hidden-low', { stock: 2, active: false })
    await product('deleted', { stock: 3, deleted: true })
    await product('parent', { stock: 0 })
    await product('shade', { stock: 4, specs: { __variantParentId: 'parent' } })
    await product('unlinked-low', { stock: 5, linked: false })
    await product('unlinked-conditional', { stock: 10000, linked: false })
  })

  it('lists exactly the products that the dashboard tile counts', async () => {
    const metrics = await getStockMetrics(db)
    expect(metrics).toEqual({ outOfStock: 2, lowStock: 3, unconfirmedLow: 1 })
    const [out, low, unlinked] = await Promise.all([list({ group: 'out' }), list({ group: 'low' }), list({ group: 'unlinked' })])
    expect(ids(out)).toEqual(['negative', 'zero'])
    expect(ids(low)).toEqual(['one', 'shade', 'five'])
    expect(ids(unlinked)).toEqual(['unlinked-low'])
    expect([out.total, low.total, unlinked.total]).toEqual([metrics.outOfStock, metrics.lowStock, metrics.unconfirmedLow])
  })

  it('counts active products without variant parents, the unlinked ones apart', async () => {
    const all = await list({ group: 'all' })
    expect(all).toMatchObject({ total: 8, productCount: 8, unlinkedCount: 2 })
    expect((await list({ group: 'all', linkedOnly: true })).total).toBe(6)
  })

  it('applies another threshold to the list and to the counts alike', async () => {
    expect(await getStockMetrics(db, 1)).toEqual({ outOfStock: 2, lowStock: 1, unconfirmedLow: 0 })
    expect(ids(await list({ threshold: 1 }))).toEqual(['one'])
    expect(ids(await list({ threshold: 0 }))).toEqual([])
    expect(ids(await list({ group: 'out', threshold: 0 }))).toEqual(['negative', 'zero'])
  })

  it('searches by title, brand and SKU literally and pages in a stable order', async () => {
    expect(ids(await list({ search: 'shampoo' }))).toEqual(['one'])
    expect(ids(await list({ search: 'ACME' }))).toEqual(['one'])
    expect(ids(await list({ search: '100%' }))).toEqual(['one'])
    expect(ids(await list({ search: 'U_1' }))).toEqual(['one'])
    expect(ids(await list({ search: '%' }))).toEqual(['one'])
    const page = await list({ limit: 1, offset: 1 })
    expect(ids(page)).toEqual(['shade'])
    expect(page.total).toBe(3)
    expect(page.products[0]).toEqual({ id: 'shade', title: 'shade', brand: 'Brand', category: 'hair', stock: 4, sku: null, price: 10, synced: true })
  })

  it('reports by e-mail the same products, hidden ones left out', async () => {
    const report = await getStockReport(5, db)
    expect(report.filter((row) => row.synced).map((row) => row.id)).toEqual(['negative', 'zero', 'one', 'shade', 'five'])
    expect(report.filter((row) => !row.synced).map((row) => row.id)).toEqual(['unlinked-low'])
    expect((await getStockReport(0, db)).map((row) => row.id)).toEqual(['negative', 'zero'])
  })
})
