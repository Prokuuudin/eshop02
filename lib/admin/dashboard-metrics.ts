import 'server-only'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { newShopOrderSql } from '@/lib/order-origin-sql'

/**
 * The figures of both admin dashboards (/admin and /account), of /admin/sales/analytics and of
 * /admin/stock-alerts, and the definitions that analytics-metrics.ts builds the other analytics
 * sections from. One definition for each figure, so equal periods show equal numbers:
 *
 * - orders: orders of the new shop (no nopCommerce history) that are not cancelled;
 * - paid orders: those of them with paymentStatus 'paid'. A full refund sets 'refunded', so it
 *   leaves revenue, the average and the units at once;
 * - revenue: what the customers paid for the paid orders (Order.total: VAT and delivery included,
 *   discounts and spent points deducted);
 * - goods value: list price x ordered quantity of the paid order lines. It is not revenue:
 *   revenue = goods value - order discounts - spent points + delivery;
 * - units: quantities of the paid orders less the quantities of refunded/completed returns;
 * - days: calendar days in Europe/Riga, "last N days" includes today.
 *
 * The data model limits two figures, and neither is estimated here:
 * - an order has no payment date, so periods go by the day the order was placed;
 * - a partial return stores the list price of the goods, not the amount paid back, so it is not
 *   deducted from revenue; partialReturnOrderCount tells that such orders are in the figures.
 */
export const DASHBOARD_TIME_ZONE = 'Europe/Riga'
export const LOW_STOCK_MAX = 5
const RECENT_DAYS = 7
/** Main period of the order tiles on both dashboards. */
const TILE_DAYS = 30

const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'] as const
type OrderStatus = (typeof ORDER_STATUSES)[number]

export type Db = Pick<typeof prisma, '$queryRaw'>

export type OrderMetrics = {
  orderCount: number
  /** Cancelled orders included: the list size shown on /admin/orders. */
  totalOrderCount: number
  todayOrderCount: number
  paidOrderCount: number
  revenue: number
  avgOrderValue: number
  itemsSold: number
  todayRevenue: number
  yesterdayRevenue: number
  last7DaysRevenue: number
  /** Calendar month in Riga, from its first day to today. */
  monthRevenue: number
  /** The same figures as above for the last 30 days, whatever the chart period is. */
  last30Days: Pick<OrderMetrics, 'orderCount' | 'paidOrderCount' | 'revenue' | 'avgOrderValue' | 'itemsSold' | 'partialReturnOrderCount'>
  /** Paid orders with a refunded/completed return whose money is not deducted from revenue. */
  partialReturnOrderCount: number
  /** Shown on /admin/orders. */
  shippedDeliveredRevenue: number
  statusCounts: Record<OrderStatus, number>
  /** Paid orders by day, days without sales included. */
  chart: { date: string; revenue: number; orderCount: number }[]
}

export type CustomerMetrics = {
  activated: number
  newLast7Days: number
  /** Activated before activation dates were stored, or through password recovery. */
  activationDateUnknown: number
}

export type StockMetrics = {
  outOfStock: number
  lowStock: number
  /** Products without a GrinS link at or below the threshold: their stock is not a confirmed quantity. */
  unconfirmedLow: number
}

export type SalesAnalytics = Pick<OrderMetrics, 'orderCount' | 'paidOrderCount' | 'revenue' | 'avgOrderValue' | 'partialReturnOrderCount' | 'chart'> & {
  /** Distinct e-mails of the paid orders. */
  uniqueCustomers: number
  /**
   * Paid order lines. Units are net of returns and add up to OrderMetrics.itemsSold; `revenue` here
   * is the goods value, so order discounts, points, delivery and returns are not in it.
   */
  topProducts: { id: string; title: string; qty: number; revenue: number }[]
  topCategories: { cat: string; qty: number; revenue: number }[]
}

export type StockGroup = 'out' | 'low' | 'unlinked' | 'all'
export type StockProduct = {
  id: string; title: string; brand: string; category: string; stock: number; sku: string | null; price: number
  /** Linked to GrinS: the stock is a confirmed quantity. */
  synced: boolean
}
export type StockList = { products: StockProduct[]; total: number; productCount: number; unlinkedCount: number }

export type DashboardSummary = { customers: CustomerMetrics; stock: StockMetrics }

/** Calendar day in Riga of a Prisma DateTime column (timestamp without time zone, UTC). */
const rigaDay = (column: Prisma.Sql): Prisma.Sql => Prisma.sql`(${column} AT TIME ZONE 'UTC' AT TIME ZONE ${DASHBOARD_TIME_ZONE}::text)::date`
export const rigaToday = (now: Date): Prisma.Sql => Prisma.sql`(${now.toISOString()}::timestamptz AT TIME ZONE ${DASHBOARD_TIME_ZONE}::text)::date`
const firstDay = (now: Date, days: number): Prisma.Sql => Prisma.sql`(${rigaToday(now)} - ${days - 1}::int)`
/** Condition on the CTE shop_orders aliased `s`: the last `days` Riga days, or all time when null. */
export const inPeriod = (days: number | null, now: Date): Prisma.Sql =>
  days === null ? Prisma.sql`TRUE` : Prisma.sql`s.day BETWEEN ${firstDay(now, days)} AND ${rigaToday(now)}`
/** ILIKE pattern for a literal substring. */
export const likePattern = (search: string): string => `%${search.replace(/[\\%_]/g, '\\$&')}%`

/** CTE: orders of the new shop; `counted` = not cancelled, `paid` = the orders behind revenue. */
export const shopOrders = Prisma.sql`
  shop_orders AS (
    SELECT o.id, o.total, o.items, o.email, o."userId", o."createdAt", o."promoCode", o.subtotal, o.discount, o.delivery, o."bonusSpent",
      COALESCE(osr.status, 'pending') AS status,
      COALESCE(osr.status, 'pending') <> 'cancelled' AS counted,
      COALESCE(osr.status, 'pending') <> 'cancelled' AND o."paymentStatus" = 'paid' AS paid,
      ${rigaDay(Prisma.sql`o."createdAt"`)} AS day
    FROM "Order" o
    LEFT JOIN "OrderStatusRecord" osr ON osr."orderId" = o.id
    WHERE ${newShopOrderSql}
  )`

/** CTE: units taken back by order and product; a requested or rejected return changes nothing. */
const returnedUnits = Prisma.sql`
  returned_units AS (
    SELECT r."orderId" AS order_id, item->>'productId' AS product_id, SUM((item->>'quantity')::numeric) AS qty
    FROM "ReturnRequest" r CROSS JOIN LATERAL jsonb_array_elements(r.items) item
    WHERE r.status IN ('refunded', 'completed')
    GROUP BY 1, 2
  )`

/**
 * CTEs shop_orders, returned_units and sold_lines: the paid order lines matching `where` (a condition
 * on shop_orders `s`), one row per order and product, as an order may hold a product in several
 * lines. `qty` is net of returns, `amount` is the goods value. A line carries one brand and one
 * category, saved with the order, so products, brands and categories add up to the same sums.
 * Shades of a variant product are products of their own and are not merged into the parent.
 */
export const soldLines = (where: Prisma.Sql): Prisma.Sql => Prisma.sql`
  ${shopOrders}, ${returnedUnits}, ordered_lines AS (
    SELECT s.id AS order_id, s.day, item->>'id' AS product_id, MAX(item->>'title') AS title,
      COALESCE(NULLIF(MAX(item->>'brand'), ''), '—') AS brand, COALESCE(NULLIF(MAX(item->>'category'), ''), '—') AS cat,
      SUM((item->>'quantity')::numeric) AS qty,
      SUM((item->>'quantity')::numeric * (item->>'price')::numeric) AS amount
    FROM shop_orders s CROSS JOIN LATERAL jsonb_array_elements(s.items) item
    WHERE s.paid AND ${where}
    GROUP BY 1, 2, 3
  ), sold_lines AS (
    SELECT l.order_id, l.day, l.product_id, l.title, l.brand, l.cat, COALESCE(l.amount, 0) AS amount, GREATEST(l.qty - COALESCE(r.qty, 0), 0) AS qty
    FROM ordered_lines l LEFT JOIN returned_units r ON r.order_id = l.order_id AND r.product_id = l.product_id
  )`

type ChartRow = { date: string; revenue: string; orderCount: number }

/** Paid orders by day from `start` to today, days without sales included; no days when `start` is NULL. */
const chartSql = (start: Prisma.Sql, now: Date): Prisma.Sql => Prisma.sql`
  WITH ${shopOrders}, period AS (SELECT ${start} AS start)
  SELECT to_char(d.day, 'YYYY-MM-DD') AS date, COALESCE(SUM(s.total), 0)::text AS revenue, COUNT(s.id)::int AS "orderCount"
  FROM (SELECT p.start + n AS day FROM period p CROSS JOIN LATERAL generate_series(0, ${rigaToday(now)} - p.start) n) d
  LEFT JOIN shop_orders s ON s.day = d.day AND s.paid
  GROUP BY d.day ORDER BY d.day`
const toChart = (rows: ChartRow[]): OrderMetrics['chart'] => rows.map((row) => ({ ...row, revenue: Number(row.revenue) }))

type TotalsRow = {
  orderCount: number; totalOrderCount: number; todayOrderCount: number; paidOrderCount: number
  revenue: string; avgOrderValue: string; shippedDeliveredRevenue: string
  todayRevenue: string; yesterdayRevenue: string; last7DaysRevenue: string; monthRevenue: string
}
type UnitsRow = { itemsSold: number; last30DaysItemsSold: number; partialReturnOrderCount: number }

export async function getOrderMetrics(chartDays: number, db: Db = prisma, now: Date = new Date()): Promise<OrderMetrics> {
  const today = rigaToday(now)
  const [totalsRows, unitsRows, last30Days, statusRows, chartRows] = await Promise.all([
    // Money is summed and rounded as numeric and leaves SQL as text, never as a float.
    db.$queryRaw<TotalsRow[]>(Prisma.sql`
      WITH ${shopOrders}
      SELECT
        COUNT(*) FILTER (WHERE counted)::int AS "orderCount",
        COUNT(*)::int AS "totalOrderCount",
        COUNT(*) FILTER (WHERE counted AND day = ${today})::int AS "todayOrderCount",
        COUNT(*) FILTER (WHERE paid)::int AS "paidOrderCount",
        COALESCE(SUM(total) FILTER (WHERE paid), 0)::text AS "revenue",
        COALESCE(ROUND(AVG(total) FILTER (WHERE paid), 2), 0)::text AS "avgOrderValue",
        COALESCE(SUM(total) FILTER (WHERE paid AND day = ${today}), 0)::text AS "todayRevenue",
        COALESCE(SUM(total) FILTER (WHERE paid AND day = ${today} - 1), 0)::text AS "yesterdayRevenue",
        COALESCE(SUM(total) FILTER (WHERE paid AND day BETWEEN ${firstDay(now, RECENT_DAYS)} AND ${today}), 0)::text AS "last7DaysRevenue",
        COALESCE(SUM(total) FILTER (WHERE paid AND day BETWEEN date_trunc('month', ${today}::timestamp)::date AND ${today}), 0)::text AS "monthRevenue",
        COALESCE(SUM(total) FILTER (WHERE status IN ('shipped', 'delivered')), 0)::text AS "shippedDeliveredRevenue"
      FROM shop_orders`),
    db.$queryRaw<UnitsRow[]>(Prisma.sql`
      WITH ${shopOrders}, ${returnedUnits}, sold AS (
        SELECT ${inPeriod(TILE_DAYS, now)} AS in_tile_days,
          (SELECT COALESCE(SUM((item->>'quantity')::numeric), 0) FROM jsonb_array_elements(s.items) item) AS ordered,
          (SELECT SUM(r.qty) FROM returned_units r WHERE r.order_id = s.id) AS returned
        FROM shop_orders s WHERE s.paid
      )
      SELECT COALESCE(SUM(GREATEST(ordered - COALESCE(returned, 0), 0)), 0)::int AS "itemsSold",
        COALESCE(SUM(GREATEST(ordered - COALESCE(returned, 0), 0)) FILTER (WHERE in_tile_days), 0)::int AS "last30DaysItemsSold",
        COUNT(returned)::int AS "partialReturnOrderCount"
      FROM sold`),
    getPeriodTotals(TILE_DAYS, db, now),
    db.$queryRaw<{ status: string; count: number }[]>(Prisma.sql`
      WITH ${shopOrders} SELECT status, COUNT(*)::int AS count FROM shop_orders GROUP BY status`),
    db.$queryRaw<ChartRow[]>(chartSql(firstDay(now, chartDays), now)),
  ])

  const totals = totalsRows[0]
  const counts = new Map(statusRows.map((row) => [row.status, row.count]))
  return {
    orderCount: totals.orderCount,
    totalOrderCount: totals.totalOrderCount,
    todayOrderCount: totals.todayOrderCount,
    paidOrderCount: totals.paidOrderCount,
    revenue: Number(totals.revenue),
    avgOrderValue: Number(totals.avgOrderValue),
    todayRevenue: Number(totals.todayRevenue),
    yesterdayRevenue: Number(totals.yesterdayRevenue),
    last7DaysRevenue: Number(totals.last7DaysRevenue),
    monthRevenue: Number(totals.monthRevenue),
    last30Days: {
      orderCount: last30Days.orderCount,
      paidOrderCount: last30Days.paidOrderCount,
      revenue: last30Days.revenue,
      avgOrderValue: last30Days.avgOrderValue,
      itemsSold: unitsRows[0].last30DaysItemsSold,
      partialReturnOrderCount: last30Days.partialReturnOrderCount,
    },
    shippedDeliveredRevenue: Number(totals.shippedDeliveredRevenue),
    itemsSold: unitsRows[0].itemsSold,
    partialReturnOrderCount: unitsRows[0].partialReturnOrderCount,
    statusCounts: Object.fromEntries(ORDER_STATUSES.map((status) => [status, counts.get(status) ?? 0])) as Record<OrderStatus, number>,
    chart: toChart(chartRows),
  }
}

export type PeriodTotals = Pick<SalesAnalytics, 'orderCount' | 'paidOrderCount' | 'revenue' | 'avgOrderValue' | 'uniqueCustomers' | 'partialReturnOrderCount'>

/** Orders, revenue, average and buyers of one period: the last `days` Riga days, or all time when null. */
export async function getPeriodTotals(days: number | null, db: Db = prisma, now: Date = new Date()): Promise<PeriodTotals> {
  const [totals] = await db.$queryRaw<(Omit<PeriodTotals, 'revenue' | 'avgOrderValue'> & { revenue: string; avgOrderValue: string })[]>(Prisma.sql`
    WITH ${shopOrders}, ${returnedUnits}
    SELECT
      COUNT(*) FILTER (WHERE s.counted)::int AS "orderCount",
      COUNT(*) FILTER (WHERE s.paid)::int AS "paidOrderCount",
      COALESCE(SUM(s.total) FILTER (WHERE s.paid), 0)::text AS "revenue",
      COALESCE(ROUND(AVG(s.total) FILTER (WHERE s.paid), 2), 0)::text AS "avgOrderValue",
      COUNT(DISTINCT LOWER(s.email)) FILTER (WHERE s.paid)::int AS "uniqueCustomers",
      COUNT(*) FILTER (WHERE s.paid AND EXISTS (SELECT 1 FROM returned_units r WHERE r.order_id = s.id))::int AS "partialReturnOrderCount"
    FROM shop_orders s WHERE ${inPeriod(days, now)}`)
  return { ...totals, revenue: Number(totals.revenue), avgOrderValue: Number(totals.avgOrderValue) }
}

/** The dashboard figures for one period: the last `days` Riga days, or all time when null. */
export async function getSalesAnalytics(days: number | null, db: Db = prisma, now: Date = new Date()): Promise<SalesAnalytics> {
  const chartStart = days === null ? Prisma.sql`(SELECT MIN(day) FROM shop_orders WHERE paid)` : firstDay(now, days)
  const lines = soldLines(inPeriod(days, now))

  const [totals, chartRows, productRows, categoryRows] = await Promise.all([
    getPeriodTotals(days, db, now),
    db.$queryRaw<ChartRow[]>(chartSql(chartStart, now)),
    db.$queryRaw<{ id: string; title: string; qty: number; revenue: string }[]>(Prisma.sql`
      WITH ${lines}
      SELECT product_id AS id, MAX(title) AS title, SUM(qty)::int AS qty, SUM(amount)::text AS revenue
      FROM sold_lines WHERE product_id IS NOT NULL
      GROUP BY product_id ORDER BY SUM(amount) DESC, product_id LIMIT 10`),
    db.$queryRaw<{ cat: string; qty: number; revenue: string }[]>(Prisma.sql`
      WITH ${lines}
      SELECT cat, SUM(qty)::int AS qty, SUM(amount)::text AS revenue
      FROM sold_lines GROUP BY cat ORDER BY SUM(amount) DESC, cat`),
  ])

  return {
    ...totals,
    chart: toChart(chartRows),
    topProducts: productRows.map((row) => ({ ...row, revenue: Number(row.revenue) })),
    topCategories: categoryRows.map((row) => ({ ...row, revenue: Number(row.revenue) })),
  }
}

/**
 * Activated customers: the owner set a password (imports and card approvals leave
 * mustChangePassword on) and holds a client card, without which a customer cannot sign in.
 *
 * The only stored date of an activation is InvitationToken.acceptedAt: it is written once, by the
 * activation itself, and the earliest one is the first activation. User.privacyAcknowledgedAt is
 * not such a date: a card application fills it before the activation and a repeated activation
 * overwrites it. Without an accepted invitation the date is unknown, never substituted.
 */
export async function getCustomerMetrics(db: Db = prisma, now: Date = new Date()): Promise<CustomerMetrics> {
  const [row] = await db.$queryRaw<CustomerMetrics[]>(Prisma.sql`
    WITH customers AS (
      SELECT u.id, MIN(t."acceptedAt") AS activated_at
      FROM "User" u
      LEFT JOIN "InvitationToken" t ON t."userId" = u.id AND t."acceptedAt" IS NOT NULL
      WHERE u."platformRole" = 'customer' AND u."teamRole" IS DISTINCT FROM 'manager'
        AND NOT u."mustChangePassword" AND u."cardNumber" IS NOT NULL
      GROUP BY u.id
    )
    SELECT COUNT(*)::int AS "activated",
      COUNT(*) FILTER (WHERE ${rigaDay(Prisma.sql`activated_at`)} >= ${firstDay(now, RECENT_DAYS)})::int AS "newLast7Days",
      COUNT(*) FILTER (WHERE activated_at IS NULL)::int AS "activationDateUnknown"
    FROM customers`)
  return row
}

/**
 * Active products only. A parent of linked shades has no stock of its own and is never sold, so
 * its shades are counted instead. Products without a GrinS link carry a conditional stock
 * (usually 10000, "in stock without a quantity") and never enter the two confirmed figures.
 */
const stockScope = Prisma.sql`p."isActive" AND NOT p."isDeleted"
  AND NOT EXISTS (SELECT 1 FROM "Product" shade WHERE shade."technicalSpecs"->>'__variantParentId' = p.id)`

const stockGroup = (group: StockGroup, threshold: number): Prisma.Sql => ({
  out: Prisma.sql`(p."externalId" IS NOT NULL AND p.stock <= 0)`,
  low: Prisma.sql`(p."externalId" IS NOT NULL AND p.stock BETWEEN 1 AND ${threshold}::int)`,
  unlinked: Prisma.sql`(p."externalId" IS NULL AND p.stock <= ${threshold}::int)`,
  all: Prisma.sql`TRUE`,
})[group]

const stockColumns = Prisma.sql`p.id, p.title, p.brand, p.category, p.stock, p.sku, p.price::text AS price, p."externalId" IS NOT NULL AS synced`
type StockRow = Omit<StockProduct, 'price'> & { price: string }
const toStockProducts = (rows: StockRow[]): StockProduct[] => rows.map((row) => ({ ...row, price: Number(row.price) }))

export async function getStockMetrics(db: Db = prisma, threshold: number = LOW_STOCK_MAX): Promise<StockMetrics> {
  const [row] = await db.$queryRaw<StockMetrics[]>(Prisma.sql`
    SELECT COUNT(*) FILTER (WHERE ${stockGroup('out', threshold)})::int AS "outOfStock",
      COUNT(*) FILTER (WHERE ${stockGroup('low', threshold)})::int AS "lowStock",
      COUNT(*) FILTER (WHERE ${stockGroup('unlinked', threshold)})::int AS "unconfirmedLow"
    FROM "Product" p WHERE ${stockScope}`)
  return row
}

type StockListInput = { group: StockGroup; threshold: number; search: string; linkedOnly: boolean; limit: number; offset: number }

/** One page of the products behind the getStockMetrics counts, the lowest stock first. */
export async function getStockList({ group, threshold, search, linkedOnly, limit, offset }: StockListInput, db: Db = prisma): Promise<StockList> {
  const pattern = likePattern(search)
  const where = Prisma.sql`${stockScope} AND ${stockGroup(group, threshold)}
    AND (${!linkedOnly}::boolean OR p."externalId" IS NOT NULL)
    AND (p.title ILIKE ${pattern} OR p.brand ILIKE ${pattern} OR p.sku ILIKE ${pattern})`
  const [rows, [counts]] = await Promise.all([
    db.$queryRaw<StockRow[]>(Prisma.sql`
      SELECT ${stockColumns} FROM "Product" p WHERE ${where}
      ORDER BY p.stock, p.title, p.id LIMIT ${limit}::int OFFSET ${offset}::int`),
    db.$queryRaw<Omit<StockList, 'products'>[]>(Prisma.sql`
      SELECT (SELECT COUNT(*) FROM "Product" p WHERE ${where})::int AS "total",
        COUNT(*)::int AS "productCount",
        COUNT(*) FILTER (WHERE p."externalId" IS NULL)::int AS "unlinkedCount"
      FROM "Product" p WHERE ${stockScope}`),
  ])
  return { ...counts, products: toStockProducts(rows) }
}

/** Every product of the out, low and unlinked groups, the unlinked ones last. */
export async function getStockReport(threshold: number, db: Db = prisma): Promise<StockProduct[]> {
  return toStockProducts(await db.$queryRaw<StockRow[]>(Prisma.sql`
    SELECT ${stockColumns} FROM "Product" p
    WHERE ${stockScope} AND (${stockGroup('out', threshold)} OR ${stockGroup('low', threshold)} OR ${stockGroup('unlinked', threshold)})
    ORDER BY p."externalId" IS NULL, p.stock, p.title, p.id`))
}
