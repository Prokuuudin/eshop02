import 'server-only'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { getPeriodTotals, inPeriod, likePattern, rigaToday, shopOrders, soldLines, type Db, type PeriodTotals } from '@/lib/admin/dashboard-metrics'

/**
 * The analytics sections that ask their own questions: products and categories, ABC/XYZ, buyer
 * cohorts and promo codes. Which orders count, what is paid, units net of returns, the goods value
 * and Riga days are defined once, in dashboard-metrics.ts; here is only what a section adds.
 */

/** Goods value and what turns it into the revenue of the same paid orders. */
export type GoodsToRevenue = {
  goodsValue: number
  discounts: number
  points: number
  delivery: number
  /** What the four parts do not explain, e.g. VAT on top of a net-priced order. Normally 0. */
  other: number
}
type Ranked = { qty: number; goodsValue: number }
export type BreakdownProduct = Ranked & { id: string; title: string; brand: string }
export type BreakdownBrand = Ranked & { brand: string }
export type BreakdownCategory = Ranked & { cat: string }

export type SalesBreakdown = Omit<PeriodTotals, 'uniqueCustomers'> & GoodsToRevenue & {
  itemsSold: number
  /** Products with at least one unit sold and not returned. */
  uniqueProducts: number
  topProductsByValue: BreakdownProduct[]
  topProductsByQty: BreakdownProduct[]
  topBrandsByValue: BreakdownBrand[]
  topBrandsByQty: BreakdownBrand[]
  categorySummary: BreakdownCategory[]
  /** By calendar month in Riga, 'YYYY-MM'. */
  categoryTrend: (BreakdownCategory & { month: string })[]
}

/** A row as SQL returns it: money as text, never as a float. */
type MoneyText<T> = Omit<T, 'goodsValue'> & { goodsValue: string }
type Ranks = { valueRank: number; qtyRank: number }

const TOP_PRODUCTS = 10
const TOP_BRANDS = 15

export async function getSalesBreakdown(days: number | null, db: Db = prisma, now: Date = new Date()): Promise<SalesBreakdown> {
  const lines = soldLines(inPeriod(days, now))
  const ranks = Prisma.sql`ROW_NUMBER() OVER (ORDER BY amount DESC, key)::int AS "valueRank", ROW_NUMBER() OVER (ORDER BY qty DESC, amount DESC, key)::int AS "qtyRank"`

  const [totals, [goods], [units], productRows, brandRows, categoryRows, trendRows] = await Promise.all([
    getPeriodTotals(days, db, now),
    db.$queryRaw<Record<keyof GoodsToRevenue, string>[]>(Prisma.sql`
      WITH ${shopOrders}, parts AS (
        SELECT s.total, s.discount, s.delivery, ROUND(COALESCE(s."bonusSpent", 0)::numeric / 100, 2) AS points,
          (SELECT COALESCE(SUM((item->>'quantity')::numeric * (item->>'price')::numeric), 0) FROM jsonb_array_elements(s.items) item) AS goods
        FROM shop_orders s WHERE s.paid AND ${inPeriod(days, now)}
      )
      SELECT COALESCE(SUM(goods), 0)::text AS "goodsValue", COALESCE(SUM(discount), 0)::text AS "discounts",
        COALESCE(SUM(points), 0)::text AS "points", COALESCE(SUM(delivery), 0)::text AS "delivery",
        COALESCE(SUM(total - (goods - discount - points + delivery)), 0)::text AS "other"
      FROM parts`),
    db.$queryRaw<Pick<SalesBreakdown, 'itemsSold' | 'uniqueProducts'>[]>(Prisma.sql`
      WITH ${lines}
      SELECT COALESCE(SUM(qty), 0)::int AS "itemsSold", COUNT(DISTINCT product_id) FILTER (WHERE qty > 0)::int AS "uniqueProducts"
      FROM sold_lines`),
    db.$queryRaw<(MoneyText<BreakdownProduct> & Ranks)[]>(Prisma.sql`
      WITH ${lines}, totals AS (
        SELECT product_id AS key, MAX(title) AS title, MAX(brand) AS brand, SUM(qty)::int AS qty, SUM(amount) AS amount
        FROM sold_lines WHERE product_id IS NOT NULL GROUP BY product_id
      ), ranked AS (SELECT *, ${ranks} FROM totals)
      SELECT key AS id, title, brand, qty, amount::text AS "goodsValue", "valueRank", "qtyRank"
      FROM ranked WHERE LEAST("valueRank", "qtyRank") <= ${TOP_PRODUCTS}::int`),
    db.$queryRaw<(MoneyText<BreakdownBrand> & Ranks)[]>(Prisma.sql`
      WITH ${lines}, totals AS (
        SELECT brand AS key, SUM(qty)::int AS qty, SUM(amount) AS amount FROM sold_lines GROUP BY brand
      ), ranked AS (SELECT *, ${ranks} FROM totals)
      SELECT key AS brand, qty, amount::text AS "goodsValue", "valueRank", "qtyRank"
      FROM ranked WHERE LEAST("valueRank", "qtyRank") <= ${TOP_BRANDS}::int`),
    db.$queryRaw<MoneyText<BreakdownCategory>[]>(Prisma.sql`
      WITH ${lines}
      SELECT cat, SUM(qty)::int AS qty, SUM(amount)::text AS "goodsValue"
      FROM sold_lines GROUP BY cat ORDER BY SUM(amount) DESC, cat`),
    db.$queryRaw<MoneyText<SalesBreakdown['categoryTrend'][number]>[]>(Prisma.sql`
      WITH ${lines}
      SELECT to_char(day, 'YYYY-MM') AS month, cat, SUM(qty)::int AS qty, SUM(amount)::text AS "goodsValue"
      FROM sold_lines GROUP BY 1, 2 ORDER BY 1, 2`),
  ])

  const toNumber = <T extends { goodsValue: string }>(row: T) => ({ ...row, goodsValue: Number(row.goodsValue) })
  const top = <T extends Ranks>(rows: T[], rank: keyof Ranks, limit: number): T[] =>
    rows.filter((row) => row[rank] <= limit).sort((a, b) => a[rank] - b[rank])
  const toProduct = ({ id, title, brand, qty, goodsValue }: MoneyText<BreakdownProduct>) => ({ id, title, brand, qty, goodsValue: Number(goodsValue) })
  const toBrand = ({ brand, qty, goodsValue }: MoneyText<BreakdownBrand>) => ({ brand, qty, goodsValue: Number(goodsValue) })
  // Goods that were all returned were not sold: no place in a ranking by units.
  const sold = (row: { qty: number }): boolean => row.qty > 0

  return {
    orderCount: totals.orderCount,
    paidOrderCount: totals.paidOrderCount,
    revenue: totals.revenue,
    avgOrderValue: totals.avgOrderValue,
    partialReturnOrderCount: totals.partialReturnOrderCount,
    goodsValue: Number(goods.goodsValue),
    discounts: Number(goods.discounts),
    points: Number(goods.points),
    delivery: Number(goods.delivery),
    other: Number(goods.other),
    ...units,
    topProductsByValue: top(productRows, 'valueRank', TOP_PRODUCTS).map(toProduct),
    topProductsByQty: top(productRows, 'qtyRank', TOP_PRODUCTS).filter(sold).map(toProduct),
    topBrandsByValue: top(brandRows, 'valueRank', TOP_BRANDS).map(toBrand),
    topBrandsByQty: top(brandRows, 'qtyRank', TOP_BRANDS).filter(sold).map(toBrand),
    categorySummary: categoryRows.map(toNumber),
    categoryTrend: trendRows.map(toNumber),
  }
}

export type AbcPeriod = '30d' | '90d' | '365d' | 'all'
export type AbcGrade = 'A' | 'B' | 'C'
export type XyzGrade = 'X' | 'Y' | 'Z'
type AbcCell = { count: number; goodsValue: number }
export type AbcRow = {
  id: string
  title: string
  brand: string
  qty: number
  goodsValue: number
  /** Share of the goods value of all products of the period, and the running total of the shares. */
  share: number
  cumShare: number
  grade: AbcGrade
  /** null: too few observations to tell a demand pattern. Never replaced by Z. */
  xyzGrade: XyzGrade | null
  variationCoeff: number | null
}
export type XyzState = {
  /** history: sales do not cover the window yet; observations: they do, but no product has enough orders. */
  status: 'history' | 'observations' | 'ready'
  bucket: 'day' | 'week' | 'month'
  buckets: number
  /** Paid orders with a product that the window must hold before the product gets a group. */
  minOrders: number
  /** 'YYYY-MM-DD': the first paid order, and the day from which complete buckets cover the window. */
  historyStart: string | null
  availableFrom: string | null
  classified: number
  unclassified: number
}
export type AbcAnalysis = {
  rows: AbcRow[]
  /** Rows matching the filters. */
  total: number
  /** Paid orders behind the whole analysis. */
  paidOrderCount: number
  summary: Record<AbcGrade, AbcCell>
  /** Products with an XYZ group only. */
  matrix: Partial<Record<`${AbcGrade}${XyzGrade}`, AbcCell>>
  xyz: XyzState
}
export type AbcInput = { period: AbcPeriod; grade: AbcGrade | null; xyz: XyzGrade | null; search: string; limit: number; offset: number }

const ABC_DAYS: Record<AbcPeriod, number | null> = { '30d': 30, '90d': 90, '365d': 365, all: null }
/** XYZ looks at complete buckets only; all time uses the same 12 months as a year. */
const XYZ_WINDOW: Record<AbcPeriod, Pick<XyzState, 'bucket' | 'buckets'>> = {
  '30d': { bucket: 'day', buckets: 30 },
  '90d': { bucket: 'week', buckets: 13 },
  '365d': { bucket: 'month', buckets: 12 },
  all: { bucket: 'month', buckets: 12 },
}

/**
 * ABC: products of the paid orders by goods value; a product belongs to A while the share before
 * it is below 80%, to B below 95%, else to C.
 *
 * XYZ: variation of the units sold per bucket, empty buckets included. A group is given only when
 * 1. the whole window lies after the start of sales: a bucket without a shop is not zero demand;
 * 2. the window holds at least as many paid orders with the product as it has buckets. Below one
 *    order per bucket on average, empty buckets are a matter of chance and nearly any product
 *    would come out as Z.
 * Otherwise the group is null.
 */
export async function getAbcAnalysis({ period, grade, xyz, search, limit, offset }: AbcInput, db: Db = prisma, now: Date = new Date()): Promise<AbcAnalysis> {
  const { bucket, buckets } = XYZ_WINDOW[period]
  const step = Prisma.raw(`interval '1 ${bucket}'`)
  const bucketOf = (day: Prisma.Sql): Prisma.Sql => Prisma.sql`date_trunc(${Prisma.raw(`'${bucket}'`)}, (${day})::timestamp)`
  const pattern = likePattern(search)

  const [result] = await db.$queryRaw<(Pick<AbcAnalysis, 'rows' | 'total' | 'paidOrderCount' | 'matrix'>
    & Pick<XyzState, 'historyStart' | 'availableFrom' | 'classified' | 'unclassified'>
    & { summary: Partial<AbcAnalysis['summary']>; historyCovered: boolean })[]>(Prisma.sql`
    WITH ${soldLines(Prisma.sql`TRUE`)}, history AS (
      SELECT MIN(day) AS first_day, ${bucketOf(Prisma.sql`MIN(day)`)} AS first_bucket, ${bucketOf(rigaToday(now))} AS window_end
      FROM shop_orders WHERE paid
    ), xyz_window AS (
      SELECT first_day, window_end, window_end - ${buckets}::int * ${step} AS window_start,
        first_bucket + (CASE WHEN first_bucket = first_day::timestamp THEN 0 ELSE 1 END + ${buckets}::int) * ${step} AS available_from
      FROM history
    ), products AS (
      SELECT s.product_id AS id, MAX(s.title) AS title, MAX(s.brand) AS brand, SUM(s.qty)::int AS qty, SUM(s.amount) AS amount
      FROM sold_lines s WHERE s.product_id IS NOT NULL AND ${inPeriod(ABC_DAYS[period], now)}
      GROUP BY s.product_id
    ), demand AS (
      SELECT product_id, ${bucketOf(Prisma.sql`day`)} AS bucket, SUM(qty) AS qty, COUNT(*) AS orders
      FROM sold_lines CROSS JOIN xyz_window
      WHERE product_id IS NOT NULL AND qty > 0 AND day >= window_start AND day < window_end
      GROUP BY 1, 2
    ), variation AS (
      SELECT product_id, SUM(orders) AS orders,
        SQRT(GREATEST(SUM(qty * qty) / ${buckets}::numeric - POWER(SUM(qty) / ${buckets}::numeric, 2), 0)) / (SUM(qty) / ${buckets}::numeric) AS coeff
      FROM demand GROUP BY product_id
    ), ranked AS (
      SELECT p.*, p.amount / NULLIF(SUM(p.amount) OVER (), 0) AS share,
        SUM(p.amount) OVER (ORDER BY p.amount DESC, p.id) / NULLIF(SUM(p.amount) OVER (), 0) AS cum_share,
        CASE WHEN w.available_from <= w.window_end AND v.orders >= ${buckets}::int THEN v.coeff END AS coeff
      FROM products p CROSS JOIN xyz_window w LEFT JOIN variation v ON v.product_id = p.id
    ), classified AS (
      SELECT id, title, brand, qty, amount AS "goodsValue", ROUND(COALESCE(share, 0), 6) AS share, ROUND(COALESCE(cum_share, 0), 6) AS "cumShare",
        CASE WHEN cum_share - share < 0.8 THEN 'A' WHEN cum_share - share < 0.95 THEN 'B' ELSE 'C' END AS grade,
        CASE WHEN coeff <= 0.10 THEN 'X' WHEN coeff <= 0.25 THEN 'Y' WHEN coeff IS NOT NULL THEN 'Z' END AS "xyzGrade",
        ROUND(coeff, 4) AS "variationCoeff"
      FROM ranked
    ), filtered AS (
      SELECT * FROM classified
      WHERE (title ILIKE ${pattern} OR brand ILIKE ${pattern})
        AND (${grade}::text IS NULL OR grade = ${grade}::text) AND (${xyz}::text IS NULL OR "xyzGrade" = ${xyz}::text)
    ), page_rows AS (
      SELECT * FROM filtered ORDER BY "goodsValue" DESC, id LIMIT ${limit}::int OFFSET ${offset}::int
    )
    SELECT
      COALESCE((SELECT jsonb_agg(to_jsonb(page_rows) ORDER BY "goodsValue" DESC, id) FROM page_rows), '[]'::jsonb) AS rows,
      (SELECT COUNT(*) FROM filtered)::int AS total,
      (SELECT COUNT(*) FROM shop_orders s WHERE s.paid AND ${inPeriod(ABC_DAYS[period], now)})::int AS "paidOrderCount",
      (SELECT COALESCE(jsonb_object_agg(g.grade, g.cell), '{}'::jsonb) FROM (
        SELECT grade, jsonb_build_object('count', COUNT(*), 'goodsValue', SUM("goodsValue")) AS cell FROM classified GROUP BY grade) g) AS summary,
      (SELECT COALESCE(jsonb_object_agg(m.key, m.cell), '{}'::jsonb) FROM (
        SELECT grade || "xyzGrade" AS key, jsonb_build_object('count', COUNT(*), 'goodsValue', SUM("goodsValue")) AS cell
        FROM classified WHERE "xyzGrade" IS NOT NULL GROUP BY 1) m) AS matrix,
      (SELECT COUNT(*) FROM classified WHERE "xyzGrade" IS NOT NULL)::int AS classified,
      (SELECT COUNT(*) FROM classified WHERE "xyzGrade" IS NULL)::int AS unclassified,
      COALESCE(available_from <= window_end, FALSE) AS "historyCovered",
      to_char(first_day, 'YYYY-MM-DD') AS "historyStart", to_char(available_from, 'YYYY-MM-DD') AS "availableFrom"
    FROM xyz_window`)

  const { summary, historyCovered, historyStart, availableFrom, classified, unclassified, ...rest } = result
  const none: AbcCell = { count: 0, goodsValue: 0 }
  return {
    ...rest,
    summary: { A: none, B: none, C: none, ...summary },
    xyz: {
      status: !historyCovered ? 'history' : classified === 0 ? 'observations' : 'ready',
      bucket, buckets, minOrders: buckets, historyStart, availableFrom, classified, unclassified,
    },
  }
}

/**
 * Who bought: the account of the order. An account merge moves Order.userId to the surviving
 * account but keeps the e-mail typed in the order, so the e-mail is only the fallback: first the
 * account that has this address, then the address itself. NULL (no account, no e-mail) is nobody.
 */
const buyer = Prisma.sql`COALESCE(
  'account:' || s."userId",
  (SELECT 'account:' || MIN(u.id) FROM "User" u WHERE LOWER(BTRIM(u.email)) = LOWER(BTRIM(s.email))),
  'email:' || NULLIF(LOWER(BTRIM(s.email)), ''))`

/** `complete` is false while the month of the cell is still running. */
export type CohortCell = { offset: number; count: number; complete: boolean }
export type Retention = {
  /** Percent of `buyers`: 0 = nobody came back, null = no cohort has completed this month yet. */
  rate: number | null
  returned: number
  buyers: number
}
export type Cohorts = {
  months: number
  currentMonth: string
  /** From the first cohort of the report to the current month, months without new buyers included. */
  cohorts: { month: string; size: number; complete: boolean; cells: CohortCell[] }[]
  summary: {
    m1: Retention
    m3: Retention
    m6: Retention
    /** The last complete month against the one before. null until both are full months of sales and there is something to compare with. */
    growth: { rate: number | null; latestMonth: string; latest: number; previousMonth: string; previous: number }
  }
}

const monthIndex = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1
const monthKey = (index: number): string => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
const percent = (part: number, whole: number): number => Math.round((part / whole) * 1000) / 10

/**
 * Buyers by the Riga month of their first paid order in the new shop. The first order is looked for
 * in the whole history of the new shop, not only in the report months. Purchases in the old
 * nopCommerce shop do not count: such a customer is new to this shop.
 */
export async function getCohorts(months: number, db: Db = prisma, now: Date = new Date()): Promise<Cohorts> {
  const rows = await db.$queryRaw<{ cohort: string | null; month: string | null; buyers: number; firstDay: string | null; currentMonth: string }[]>(Prisma.sql`
    WITH ${shopOrders}, purchases AS (
      SELECT ${buyer} AS buyer, s.day FROM shop_orders s WHERE s.paid
    ), firsts AS (
      SELECT buyer, to_char(MIN(day), 'YYYY-MM') AS cohort FROM purchases WHERE buyer IS NOT NULL GROUP BY buyer
    ), activity AS (
      SELECT f.cohort, to_char(p.day, 'YYYY-MM') AS month, COUNT(DISTINCT p.buyer)::int AS buyers
      FROM purchases p JOIN firsts f ON f.buyer = p.buyer GROUP BY 1, 2
    )
    SELECT a.cohort, a.month, COALESCE(a.buyers, 0) AS buyers, p.first_day AS "firstDay", to_char(${rigaToday(now)}, 'YYYY-MM') AS "currentMonth"
    FROM (SELECT to_char(MIN(day), 'YYYY-MM-DD') AS first_day FROM purchases) p LEFT JOIN activity a ON TRUE`)

  const { currentMonth, firstDay } = rows[0]
  const current = monthIndex(currentMonth)
  const counts = new Map(rows.map((row) => [`${row.cohort}:${row.month}`, row.buyers]))
  const count = (cohort: number, month: number): number => counts.get(`${monthKey(cohort)}:${monthKey(month)}`) ?? 0

  const reportStart = current - months + 1
  const inReport = rows.flatMap((row) => (row.cohort && monthIndex(row.cohort) >= reportStart ? [monthIndex(row.cohort)] : []))
  const first = inReport.length > 0 ? Math.min(...inReport) : current + 1
  const cohorts = Array.from({ length: current - first + 1 }, (_, i) => first + i).map((cohort) => ({
    month: monthKey(cohort),
    size: count(cohort, cohort),
    complete: cohort < current,
    cells: Array.from({ length: current - cohort + 1 }, (_, offset) => ({ offset, count: count(cohort, cohort + offset), complete: cohort + offset < current })),
  }))

  const retention = (offset: number): Retention => {
    const eligible = cohorts.filter((cohort) => cohort.cells[offset]?.complete)
    const buyers = eligible.reduce((sum, cohort) => sum + cohort.size, 0)
    const returned = eligible.reduce((sum, cohort) => sum + cohort.cells[offset].count, 0)
    return { rate: buyers > 0 ? percent(returned, buyers) : null, returned, buyers }
  }
  const latest = count(current - 1, current - 1)
  const previous = count(current - 2, current - 2)
  // Sales began inside their first month, so it is no full month to compare with.
  const firstFullMonth = firstDay ? monthIndex(firstDay) + (firstDay.endsWith('-01') ? 0 : 1) : Infinity
  return {
    months,
    currentMonth,
    cohorts,
    summary: {
      m1: retention(1),
      m3: retention(3),
      m6: retention(6),
      growth: {
        rate: current - 2 >= firstFullMonth && previous > 0 ? percent(latest - previous, previous) : null,
        latestMonth: monthKey(current - 1), latest, previousMonth: monthKey(current - 2), previous,
      },
    },
  }
}

export type PromoAnalytics = {
  /** Paid orders, and those of them with a promo code: the share compares like with like. */
  paidOrderCount: number
  promoOrderCount: number
  promoOrderShare: number
  promoRevenue: number
  avgOrderValue: number
  /** Discounts of the orders with a code. Campaign and manual discounts have no code and are not here. */
  discounts: number
  /** Percent of the goods value of the same orders. */
  discountShareOfGoods: number
  /** Mean of the discount percentages of the single orders. */
  avgDiscountPercent: number
  codes: { code: string; orderCount: number; discounts: number; revenue: number; avgOrderValue: number }[]
  /** Units in the orders with a code. An order does not store which goods the code covered, so no discount is split. */
  categories: { cat: string; qty: number }[]
  recentOrders: { id: string; email: string; promoCode: string; discount: number; total: number; createdAt: string }[]
}

const RECENT_PROMO_ORDERS = 20

/** Promo codes in the paid orders of one period: the last `days` Riga days, or all time when null. */
export async function getPromoAnalytics(days: number | null, db: Db = prisma, now: Date = new Date()): Promise<PromoAnalytics> {
  const code = Prisma.sql`NULLIF(UPPER(BTRIM(s."promoCode")), '')`
  const paid = Prisma.sql`s.paid AND ${inPeriod(days, now)}`
  const [[totals], codes, categories, recentOrders] = await Promise.all([
    db.$queryRaw<(Pick<PromoAnalytics, 'paidOrderCount' | 'promoOrderCount'> & Record<'promoRevenue' | 'avgOrderValue' | 'discounts' | 'discountShareOfGoods' | 'avgDiscountPercent', string>)[]>(Prisma.sql`
      WITH ${shopOrders}, orders AS (SELECT s.total, s.discount, s.subtotal, ${code} IS NOT NULL AS promo FROM shop_orders s WHERE ${paid})
      SELECT COUNT(*)::int AS "paidOrderCount", COUNT(*) FILTER (WHERE promo)::int AS "promoOrderCount",
        COALESCE(SUM(total) FILTER (WHERE promo), 0)::text AS "promoRevenue",
        COALESCE(ROUND(AVG(total) FILTER (WHERE promo), 2), 0)::text AS "avgOrderValue",
        COALESCE(SUM(discount) FILTER (WHERE promo), 0)::text AS "discounts",
        COALESCE(ROUND(100 * SUM(discount) FILTER (WHERE promo) / NULLIF(SUM(subtotal) FILTER (WHERE promo), 0), 1), 0)::text AS "discountShareOfGoods",
        COALESCE(ROUND(AVG(100 * discount / NULLIF(subtotal, 0)) FILTER (WHERE promo), 1), 0)::text AS "avgDiscountPercent"
      FROM orders`),
    db.$queryRaw<{ code: string; orderCount: number; discounts: string; revenue: string; avgOrderValue: string }[]>(Prisma.sql`
      WITH ${shopOrders}, orders AS (SELECT s.total, s.discount, ${code} AS code FROM shop_orders s WHERE ${paid})
      SELECT code, COUNT(*)::int AS "orderCount", SUM(discount)::text AS "discounts", SUM(total)::text AS "revenue", ROUND(AVG(total), 2)::text AS "avgOrderValue"
      FROM orders WHERE code IS NOT NULL GROUP BY code ORDER BY SUM(total) DESC, code`),
    db.$queryRaw<PromoAnalytics['categories']>(Prisma.sql`
      WITH ${soldLines(Prisma.sql`${inPeriod(days, now)} AND ${code} IS NOT NULL`)}
      SELECT cat, SUM(qty)::int AS qty FROM sold_lines GROUP BY cat HAVING SUM(qty) > 0 ORDER BY SUM(qty) DESC, cat`),
    db.$queryRaw<(Omit<PromoAnalytics['recentOrders'][number], 'discount' | 'total'> & { discount: string; total: string })[]>(Prisma.sql`
      WITH ${shopOrders}
      SELECT s.id, s.email, ${code} AS "promoCode", s.discount::text AS discount, s.total::text AS total,
        to_char(s."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt"
      FROM shop_orders s WHERE ${paid} AND ${code} IS NOT NULL
      ORDER BY s."createdAt" DESC, s.id LIMIT ${RECENT_PROMO_ORDERS}::int`),
  ])

  return {
    paidOrderCount: totals.paidOrderCount,
    promoOrderCount: totals.promoOrderCount,
    promoOrderShare: totals.paidOrderCount > 0 ? percent(totals.promoOrderCount, totals.paidOrderCount) : 0,
    promoRevenue: Number(totals.promoRevenue),
    avgOrderValue: Number(totals.avgOrderValue),
    discounts: Number(totals.discounts),
    discountShareOfGoods: Number(totals.discountShareOfGoods),
    avgDiscountPercent: Number(totals.avgDiscountPercent),
    codes: codes.map((row) => ({ ...row, discounts: Number(row.discounts), revenue: Number(row.revenue), avgOrderValue: Number(row.avgOrderValue) })),
    categories,
    recentOrders: recentOrders.map((row) => ({ ...row, discount: Number(row.discount), total: Number(row.total) })),
  }
}
