import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import type { Prisma } from '@/generated/prisma/client'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { getCustomerMetrics, getOrderMetrics, getStockMetrics } from './dashboard-metrics'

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
      "paymentMethod" text NOT NULL, "paymentProvider" text, "paymentStatus" text NOT NULL DEFAULT 'unpaid');
    CREATE TABLE "OrderStatusRecord" ("orderId" text PRIMARY KEY, status text NOT NULL);
    CREATE TABLE "ReturnRequest" (id text PRIMARY KEY, "orderId" text NOT NULL, status text NOT NULL, items jsonb NOT NULL, "refundAmount" numeric(12,2) NOT NULL);
    CREATE TABLE "User" (id text PRIMARY KEY, "platformRole" text NOT NULL DEFAULT 'customer', "teamRole" text, "superAdmin" boolean NOT NULL DEFAULT false,
      "cardNumber" text, "mustChangePassword" boolean NOT NULL DEFAULT false, "privacyAcknowledgedAt" timestamp(3), "createdAt" timestamp(3) NOT NULL, "updatedAt" timestamp(3) NOT NULL);
    CREATE TABLE "InvitationToken" (id serial PRIMARY KEY, "userId" text NOT NULL, status text NOT NULL, "acceptedAt" timestamp(3));
    CREATE TABLE "Product" (id text PRIMARY KEY, stock int NOT NULL, "isActive" boolean NOT NULL DEFAULT true, "isDeleted" boolean NOT NULL DEFAULT false,
      "externalId" text, "technicalSpecs" jsonb);
  `)
}, 60_000)
afterAll(async () => { await pg.close() })
beforeEach(async () => {
  await pg.exec('TRUNCATE "Order", "OrderStatusRecord", "ReturnRequest", "User", "InvitationToken", "Product"')
})

type OrderInput = { id: string; at?: string; total?: number; pay?: string; status?: string; quantities?: number[]; method?: string; provider?: string | null }
async function order({ id, at = '2026-12-18T07:00:00', total = 10, pay = 'paid', status, quantities = [1], method = 'bank', provider = 'manual' }: OrderInput): Promise<void> {
  const items = quantities.map((quantity, index) => ({ id: `p${index}`, price: 1, quantity }))
  await pg.query('INSERT INTO "Order" VALUES ($1, $2::timestamp, $3::jsonb, $4, $5, $6, $7)', [id, at, JSON.stringify(items), total, method, provider, pay])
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

  it('returns zeroes for an empty shop', async () => {
    expect(await getOrderMetrics(7, db, NOW)).toMatchObject({ orderCount: 0, revenue: 0, avgOrderValue: 0, itemsSold: 0, last7DaysRevenue: 0, partialReturnOrderCount: 0 })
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

describe('getStockMetrics', () => {
  type ProductInput = { stock: number; active?: boolean; deleted?: boolean; linked?: boolean; specs?: Record<string, string> }
  async function product(id: string, { stock, active = true, deleted = false, linked = true, specs }: ProductInput): Promise<void> {
    await pg.query('INSERT INTO "Product" VALUES ($1, $2, $3, $4, $5, $6::jsonb)', [id, stock, active, deleted, linked ? `erp-${id}` : null, specs ? JSON.stringify(specs) : null])
  }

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
