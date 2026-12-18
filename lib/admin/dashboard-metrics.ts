import 'server-only'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { newShopOrderSql } from '@/lib/order-origin-sql'

/**
 * The figures of both admin dashboards (/admin and /account). One definition for each figure:
 *
 * - orders: orders of the new shop (no nopCommerce history) that are not cancelled;
 * - paid orders: those of them with paymentStatus 'paid'. A full refund sets 'refunded', so it
 *   leaves revenue, the average and the units at once;
 * - revenue: what the customers paid for the paid orders (Order.total: VAT and delivery included,
 *   discounts and spent points deducted);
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

const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'] as const
type OrderStatus = (typeof ORDER_STATUSES)[number]

type Db = Pick<typeof prisma, '$queryRaw'>

export type OrderMetrics = {
  orderCount: number
  /** Cancelled orders included: the list size shown on /admin/orders. */
  totalOrderCount: number
  todayOrderCount: number
  paidOrderCount: number
  revenue: number
  avgOrderValue: number
  itemsSold: number
  last7DaysRevenue: number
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

export type DashboardSummary = { customers: CustomerMetrics; stock: StockMetrics }

/** Calendar day in Riga of a Prisma DateTime column (timestamp without time zone, UTC). */
const rigaDay = (column: Prisma.Sql): Prisma.Sql => Prisma.sql`(${column} AT TIME ZONE 'UTC' AT TIME ZONE ${DASHBOARD_TIME_ZONE}::text)::date`
const rigaToday = (now: Date): Prisma.Sql => Prisma.sql`(${now.toISOString()}::timestamptz AT TIME ZONE ${DASHBOARD_TIME_ZONE}::text)::date`
const firstDay = (now: Date, days: number): Prisma.Sql => Prisma.sql`(${rigaToday(now)} - ${days - 1}::int)`

const shopOrders = Prisma.sql`
  shop_orders AS (
    SELECT o.id, o.total, o.items,
      COALESCE(osr.status, 'pending') AS status,
      COALESCE(osr.status, 'pending') <> 'cancelled' AS counted,
      COALESCE(osr.status, 'pending') <> 'cancelled' AND o."paymentStatus" = 'paid' AS paid,
      ${rigaDay(Prisma.sql`o."createdAt"`)} AS day
    FROM "Order" o
    LEFT JOIN "OrderStatusRecord" osr ON osr."orderId" = o.id
    WHERE ${newShopOrderSql}
  )`

type TotalsRow = {
  orderCount: number; totalOrderCount: number; todayOrderCount: number; paidOrderCount: number
  revenue: string; avgOrderValue: string; last7DaysRevenue: string; shippedDeliveredRevenue: string
}
type UnitsRow = { itemsSold: number; partialReturnOrderCount: number }

export async function getOrderMetrics(chartDays: number, db: Db = prisma, now: Date = new Date()): Promise<OrderMetrics> {
  const [totalsRows, unitsRows, statusRows, chartRows] = await Promise.all([
    // Money is summed and rounded as numeric and leaves SQL as text, never as a float.
    db.$queryRaw<TotalsRow[]>(Prisma.sql`
      WITH ${shopOrders}
      SELECT
        COUNT(*) FILTER (WHERE counted)::int AS "orderCount",
        COUNT(*)::int AS "totalOrderCount",
        COUNT(*) FILTER (WHERE counted AND day = ${rigaToday(now)})::int AS "todayOrderCount",
        COUNT(*) FILTER (WHERE paid)::int AS "paidOrderCount",
        COALESCE(SUM(total) FILTER (WHERE paid), 0)::text AS "revenue",
        COALESCE(ROUND(AVG(total) FILTER (WHERE paid), 2), 0)::text AS "avgOrderValue",
        COALESCE(SUM(total) FILTER (WHERE paid AND day BETWEEN ${firstDay(now, RECENT_DAYS)} AND ${rigaToday(now)}), 0)::text AS "last7DaysRevenue",
        COALESCE(SUM(total) FILTER (WHERE status IN ('shipped', 'delivered')), 0)::text AS "shippedDeliveredRevenue"
      FROM shop_orders`),
    db.$queryRaw<UnitsRow[]>(Prisma.sql`
      WITH ${shopOrders}, sold AS (
        SELECT
          (SELECT COALESCE(SUM((item->>'quantity')::numeric), 0) FROM jsonb_array_elements(s.items) item) AS ordered,
          (SELECT SUM((item->>'quantity')::numeric)
             FROM "ReturnRequest" r CROSS JOIN LATERAL jsonb_array_elements(r.items) item
             WHERE r."orderId" = s.id AND r.status IN ('refunded', 'completed')) AS returned
        FROM shop_orders s WHERE s.paid
      )
      SELECT COALESCE(SUM(GREATEST(ordered - COALESCE(returned, 0), 0)), 0)::int AS "itemsSold",
        COUNT(returned)::int AS "partialReturnOrderCount"
      FROM sold`),
    db.$queryRaw<{ status: string; count: number }[]>(Prisma.sql`
      WITH ${shopOrders} SELECT status, COUNT(*)::int AS count FROM shop_orders GROUP BY status`),
    db.$queryRaw<{ date: string; revenue: string; orderCount: number }[]>(Prisma.sql`
      WITH ${shopOrders}
      SELECT to_char(d.day, 'YYYY-MM-DD') AS date, COALESCE(SUM(s.total), 0)::text AS revenue, COUNT(s.id)::int AS "orderCount"
      FROM (SELECT ${firstDay(now, chartDays)} + n AS day FROM generate_series(0, ${chartDays - 1}::int) n) d
      LEFT JOIN shop_orders s ON s.day = d.day AND s.paid
      GROUP BY d.day ORDER BY d.day`),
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
    last7DaysRevenue: Number(totals.last7DaysRevenue),
    shippedDeliveredRevenue: Number(totals.shippedDeliveredRevenue),
    itemsSold: unitsRows[0].itemsSold,
    partialReturnOrderCount: unitsRows[0].partialReturnOrderCount,
    statusCounts: Object.fromEntries(ORDER_STATUSES.map((status) => [status, counts.get(status) ?? 0])) as Record<OrderStatus, number>,
    chart: chartRows.map((row) => ({ ...row, revenue: Number(row.revenue) })),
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
export async function getStockMetrics(db: Db = prisma): Promise<StockMetrics> {
  const [row] = await db.$queryRaw<StockMetrics[]>(Prisma.sql`
    SELECT COUNT(*) FILTER (WHERE p."externalId" IS NOT NULL AND p.stock <= 0)::int AS "outOfStock",
      COUNT(*) FILTER (WHERE p."externalId" IS NOT NULL AND p.stock > 0)::int AS "lowStock",
      COUNT(*) FILTER (WHERE p."externalId" IS NULL)::int AS "unconfirmedLow"
    FROM "Product" p
    WHERE p."isActive" AND NOT p."isDeleted" AND p.stock <= ${LOW_STOCK_MAX}::int
      AND NOT EXISTS (SELECT 1 FROM "Product" shade WHERE shade."technicalSpecs"->>'__variantParentId' = p.id)`)
  return row
}
