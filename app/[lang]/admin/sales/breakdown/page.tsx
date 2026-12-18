'use client'

import { useEffect, useMemo, useState } from 'react'
import AdminGate from '@/components/admin/AdminGate'
import type { SalesBreakdown } from '@/lib/admin/analytics-metrics'
import { LoadError } from '../../analytics/analytics-shared'
import { formatEuro } from '@/lib/utils'
import { useAdminLocale } from '@/lib/use-admin-locale'

// ─── Constants ────────────────────────────────────────────────────────────────

type Period = '7d' | '30d' | '90d' | 'all'
type Metric = 'goodsValue' | 'qty'

const monthLabel = (ym: string, locale: string): string => {
  const [y, m] = ym.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString(locale, { month: 'short', year: '2-digit' })
}

const CAT_COLORS: Record<string, string> = {
  hair: '#6366f1',
  face: '#ec4899',
  body: '#f59e0b',
  nails: '#10b981',
  equipment: '#3b82f6',
}

const pct = (v: number, total: number) => total > 0 ? `${Math.round((v / total) * 100)}%` : '—'

// ─── Chart components ─────────────────────────────────────────────────────────

function HBar({ value, max, color = '#6366f1' }: { value: number; max: number; color?: string }) {
  const w = max > 0 ? Math.max(2, (value / max) * 100) : 0
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full transition-all" style={{ width: `${w}%`, background: color }} />
    </div>
  )
}

type StackedMonth = { month: string; sortKey: string; [cat: string]: string | number }

function StackedBarChart({
  data,
  categories,
  metric,
}: {
  data: StackedMonth[]
  categories: string[]
  metric: Metric
}) {
  const { locale, l } = useAdminLocale()
  const fmt = (value: number) => formatEuro(value, locale)
  const categoryLabel = (cat: string) => cat === 'hair' ? l('Волосы', 'Hair', 'Mati') : cat === 'face' ? l('Лицо', 'Face', 'Seja') : cat === 'body' ? l('Тело', 'Body', 'Ķermenis') : cat === 'nails' ? l('Ногти', 'Nails', 'Nagi') : cat === 'equipment' ? l('Аксессуары и инструменты', 'Accessories and tools', 'Aksesuāri un instrumenti') : cat === '—' ? l('Без категории', 'Uncategorized', 'Bez kategorijas') : cat
  const [hovered, setHovered] = useState<{ monthIdx: number; cat: string } | null>(null)

  const totals = useMemo(
    () => data.map((d) => categories.reduce((s, cat) => s + ((d[cat] as number) ?? 0), 0)),
    [data, categories]
  )
  const max = Math.max(...totals, 1)
  const h = 200
  const barW = Math.max(18, Math.min(56, Math.floor(600 / Math.max(data.length, 1)) - 6))
  const gap = Math.max(4, Math.floor(600 / Math.max(data.length, 1)) - barW)
  const chartW = Math.max(600, data.length * (barW + gap) + 44)

  if (data.length === 0) {
    return <p className="py-12 text-center text-sm text-muted-foreground">{l('Нет данных', 'No data', 'Nav datu')}</p>
  }

  return (
    <div className="overflow-x-auto">
      <svg width={chartW} height={h + 56} className="block select-none">
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = 8 + (h - 8) * (1 - frac)
          const label = frac === 0 ? '0' : metric === 'goodsValue'
            ? `€${Math.round(max * frac).toLocaleString(locale)}`
            : Math.round(max * frac).toLocaleString(locale)
          return (
            <g key={frac}>
              <line x1={36} x2={chartW - 8} y1={y} y2={y} stroke="#e5e7eb" strokeWidth={1} />
              <text x={32} y={y + 4} textAnchor="end" fontSize={9} fill="#9ca3af">{label}</text>
            </g>
          )
        })}

        {data.map((d, i) => {
          const x = 36 + i * (barW + gap)
          let yTop = h + 8

          return (
            <g key={i}>
              {categories.map((cat) => {
                const val = (d[cat] as number) ?? 0
                if (val === 0) return null
                const barH = Math.max(1, (val / max) * (h - 16))
                yTop -= barH
                const isHov = hovered?.monthIdx === i && hovered.cat === cat
                return (
                  <rect
                    key={cat}
                    x={x}
                    y={yTop}
                    width={barW}
                    height={barH}
                    fill={CAT_COLORS[cat] ?? '#94a3b8'}
                    opacity={hovered && !isHov ? 0.35 : 0.88}
                    rx={cat === categories[categories.length - 1] ? 3 : 0}
                    style={{ cursor: 'default' }}
                    onMouseEnter={() => setHovered({ monthIdx: i, cat })}
                    onMouseLeave={() => setHovered(null)}
                  >
                    <title>{categoryLabel(cat)}: {metric === 'goodsValue' ? fmt(val) : `${val} ${l('шт.', 'pcs', 'gab.')}`}</title>
                  </rect>
                )
              })}
              <text
                x={x + barW / 2}
                y={h + 30}
                textAnchor="middle"
                fontSize={9}
                fill="#6b7280"
                transform={data.length > 8 ? `rotate(-30,${x + barW / 2},${h + 30})` : undefined}
              >
                {d.month}
              </text>
            </g>
          )
        })}
      </svg>

      {/* Legend */}
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 px-1">
        {categories.map((cat) => (
          <div key={cat} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: CAT_COLORS[cat] ?? '#94a3b8' }} />
            {categoryLabel(cat)}
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function SalesBreakdownPage(): React.ReactElement {
  const { locale, l } = useAdminLocale()
  const fmt = (value: number) => formatEuro(value, locale)
  const categoryLabel = (cat: string) => cat === 'hair' ? l('Волосы', 'Hair', 'Mati') : cat === 'face' ? l('Лицо', 'Face', 'Seja') : cat === 'body' ? l('Тело', 'Body', 'Ķermenis') : cat === 'nails' ? l('Ногти', 'Nails', 'Nagi') : cat === 'equipment' ? l('Аксессуары и инструменты', 'Accessories and tools', 'Aksesuāri un instrumenti') : cat === '—' ? l('Без категории', 'Uncategorized', 'Bez kategorijas') : cat
  const [period, setPeriod] = useState<Period>('30d')
  const [metric, setMetric] = useState<Metric>('goodsValue')
  // Kept with its period: the figures of one period must never stand under the name of another.
  const [loaded, setLoaded] = useState<{ period: Period; data: SalesBreakdown | null } | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/admin/sales/breakdown?period=${period}`, { signal: controller.signal, cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`status_${res.status}`))))
      .then((data: SalesBreakdown) => setLoaded({ period, data }))
      .catch((e) => { if ((e as Error).name !== 'AbortError') setLoaded({ period, data: null }) })
    return () => controller.abort()
  }, [period, reloadKey])

  const loading = loaded?.period !== period
  const data = loading ? null : loaded.data
  // Shares are taken from the same lines as the rows: goods value or units of all paid orders of the period.
  const base = data ? (metric === 'goodsValue' ? data.goodsValue : data.itemsSold) : 0

  // ── Top products / brands (server ranks both metrics; pick the active one)
  const topProducts = data ? (metric === 'goodsValue' ? data.topProductsByValue : data.topProductsByQty) : []
  const topProductMax = topProducts[0]?.[metric] ?? 1

  const topBrands = data ? (metric === 'goodsValue' ? data.topBrandsByValue : data.topBrandsByQty) : []
  const topBrandMax = topBrands[0]?.[metric] ?? 1

  // ── Category trend by month (stacked bar) - pivot flat rows into one entry per month
  const { categoryTrend, activeCategories } = useMemo(() => {
    const rows = data?.categoryTrend ?? []
    const monthMap = new Map<string, StackedMonth>()
    rows.forEach((row) => {
      if (!monthMap.has(row.month)) {
        monthMap.set(row.month, { month: monthLabel(row.month, locale), sortKey: row.month })
      }
      const entry = monthMap.get(row.month)!
      entry[row.cat] = row[metric]
    })

    const trend = Array.from(monthMap.values()).sort((a, b) => String(a.sortKey).localeCompare(String(b.sortKey)))

    return { categoryTrend: trend, activeCategories: Array.from(new Set(rows.map((row) => row.cat))) }
  }, [data, metric, locale])

  // ── Category summary (donut-like table)
  const categorySummary = [...(data?.categorySummary ?? [])].sort((a, b) => b[metric] - a[metric])

  const PERIOD_OPTIONS: { value: Period; label: string }[] = [
    { value: '7d', label: l('7 дней', '7 days', '7 dienas') },
    { value: '30d', label: l('30 дней', '30 days', '30 dienas') },
    { value: '90d', label: l('90 дней', '90 days', '90 dienas') },
    { value: 'all', label: l('Всё время', 'All time', 'Viss periods') },
  ]

  const metricNote = metric === 'goodsValue'
    ? l(
      'По ценам позиций в оплаченных заказах, без скидок на заказ, баллов и доставки. Суммы возвратов не вычтены. Доля — от стоимости всех товаров за период',
      'At line prices of paid orders, without order discounts, points and delivery. Refunded amounts are not deducted. Share of the value of all goods in the period',
      'Pēc apmaksāto pasūtījumu pozīciju cenām, bez pasūtījuma atlaidēm, punktiem un piegādes. Atmaksātās summas nav atskaitītas. Daļa no visu perioda preču vērtības',
    )
    : l(
      'Единицы в оплаченных заказах за вычетом возвратов. Доля — от всех проданных единиц за период',
      'Units in paid orders net of returns. Share of all units sold in the period',
      'Vienības apmaksātajos pasūtījumos, atskaitot atgrieztās. Daļa no visām periodā pārdotajām vienībām',
    )
  const metricTitle = metric === 'goodsValue' ? l('по стоимости товаров', 'by goods value', 'pēc preču vērtības') : l('по количеству', 'by quantity', 'pēc daudzuma')

  const sectionCls = 'rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900'
  const headerCls = 'border-b border-border px-5 py-3'
  const bodyPad = 'px-5 py-4'

  return (
    <AdminGate access="full">
      <div className="space-y-6">

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-foreground">{l('Аналитика: товары и категории', 'Analytics: products and categories', 'Analītika: produkti un kategorijas')}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {l(
                'Продажи интернет-магазина по дате заказа, включая сегодня, время Риги. Только оплаченные заказы, без отменённых',
                'Online shop sales by order date, including today, Riga time. Paid orders only, cancelled excluded',
                'Interneta veikala pārdošana pēc pasūtījuma datuma, ieskaitot šodienu, Rīgas laiks. Tikai apmaksātie pasūtījumi, bez atceltajiem',
              )}
            </p>
            {data && data.partialReturnOrderCount > 0 && (
              <p className="mt-1 text-sm text-amber-700 dark:text-amber-400">
                {l(
                  `Заказов с возвратом товаров: ${data.partialReturnOrderCount}. Сумма возврата не вычтена из выручки и стоимости товаров`,
                  `Orders with returned goods: ${data.partialReturnOrderCount}. The refunded amount is not deducted from revenue and goods value`,
                  `Pasūtījumi ar preču atgriešanu: ${data.partialReturnOrderCount}. Atmaksātā summa nav atskaitīta no ieņēmumiem un preču vērtības`,
                )}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Metric toggle */}
            <div className="flex rounded-lg border border-border bg-card p-1">
              {(['goodsValue', 'qty'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMetric(m)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    metric === m
                      ? 'bg-primary text-primary-foreground'
                      : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                  }`}
                >
                  {m === 'goodsValue' ? l('Стоимость', 'Value', 'Vērtība') : l('Кол-во', 'Quantity', 'Daudzums')}
                </button>
              ))}
            </div>
            {/* Period toggle */}
            <div className="flex rounded-lg border border-border bg-card p-1">
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setPeriod(opt.value)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    period === opt.value
                      ? 'bg-primary text-primary-foreground'
                      : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {!data && (loading
          ? <p role="status" className="py-12 text-center text-sm text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielāde…')}</p>
          : <LoadError text={l('Не удалось загрузить данные о продажах.', 'Failed to load sales data.', 'Neizdevās ielādēt pārdošanas datus.')} retryLabel={l('Повторить', 'Retry', 'Mēģināt vēlreiz')} onRetry={() => { setLoaded(null); setReloadKey((key) => key + 1) }} />)}

        {data && <>
        {/* KPIs */}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[
            { label: l('Оплаченная выручка', 'Paid revenue', 'Apmaksātie ieņēmumi'), value: fmt(data.revenue), sub: l('С НДС и доставкой, после скидок и баллов', 'With VAT and delivery, after discounts and points', 'Ar PVN un piegādi, pēc atlaidēm un punktiem') },
            { label: l('Заказы без отменённых', 'Orders, cancelled excluded', 'Pasūtījumi bez atceltajiem'), value: data.orderCount.toLocaleString(locale), sub: `${l('из них оплачено', 'of them paid', 'no tiem apmaksāti')}: ${data.paidOrderCount}` },
            { label: l('Средний чек', 'Average order', 'Vidējais pasūtījums'), value: fmt(data.avgOrderValue), sub: l('По оплаченным заказам', 'Paid orders only', 'Tikai apmaksātie pasūtījumi') },
            { label: l('Уникальных товаров', 'Unique products', 'Unikāli produkti'), value: data.uniqueProducts.toLocaleString(locale), sub: `${l('продано единиц', 'units sold', 'pārdotas vienības')}: ${data.itemsSold.toLocaleString(locale)}` },
          ].map((k) => (
            <div key={k.label} className={sectionCls + ' p-4'}>
              <p className="text-xs text-muted-foreground">{k.label}</p>
              <p className="mt-1 text-2xl font-bold text-foreground">{k.value}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{k.sub}</p>
            </div>
          ))}
        </div>

        {data.paidOrderCount > 0 && (
          <p className="text-sm text-muted-foreground">
            {l('Стоимость товаров', 'Goods value', 'Preču vērtība')} {fmt(data.goodsValue)}
            {' − '}{l('скидки', 'discounts', 'atlaides')} {fmt(data.discounts)}
            {' − '}{l('баллы', 'points', 'punkti')} {fmt(data.points)}
            {' + '}{l('доставка', 'delivery', 'piegāde')} {fmt(data.delivery)}
            {data.other !== 0 && <>{data.other > 0 ? ' + ' : ' − '}{l('прочие поправки', 'other adjustments', 'citas korekcijas')} {fmt(Math.abs(data.other))}</>}
            {' = '}{l('выручка', 'revenue', 'ieņēmumi')} {fmt(data.revenue)}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{metricNote}</p>

        {/* Top products + brands (2-col) */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">

          {/* Top-10 products */}
          <div className={sectionCls}>
            <div className={headerCls + ' flex items-center justify-between'}>
              <h2 className="text-sm font-semibold text-foreground">
                {l('Топ-10 товаров', 'Top 10 products', 'Top 10 produkti')} · {metricTitle}
              </h2>
            </div>
            {topProducts.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">{l('Нет данных за период', 'No data for this period', 'Šajā periodā nav datu')}</p>
            ) : (
              <div className="divide-y divide-border">
                {topProducts.map((p, i) => {
                  const val = p[metric]
                  const valStr = metric === 'goodsValue' ? fmt(p.goodsValue) : `${p.qty} ${l('шт.', 'pcs', 'gab.')}`
                  return (
                    <div key={i} className="px-5 py-3">
                      <div className="flex items-start justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-5 shrink-0 text-xs font-mono text-muted-foreground">{i + 1}</span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">{p.title}</p>
                            <p className="text-xs text-muted-foreground">{p.brand}</p>
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-sm font-semibold text-primary">{valStr}</p>
                          <p className="text-xs text-muted-foreground">{pct(val, base)}</p>
                        </div>
                      </div>
                      <HBar value={val} max={topProductMax} color="#6366f1" />
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Top brands */}
          <div className={sectionCls}>
            <div className={headerCls + ' flex items-center justify-between'}>
              <h2 className="text-sm font-semibold text-foreground">
                {l('Топ брендов', 'Top brands', 'Populārākie zīmoli')} · {metricTitle}
              </h2>
              <span className="text-xs text-muted-foreground">{topBrands.length} {l('брендов', 'brands', 'zīmoli')}</span>
            </div>
            {topBrands.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">{l('Нет данных за период', 'No data for this period', 'Šajā periodā nav datu')}</p>
            ) : (
              <div className="divide-y divide-border">
                {topBrands.map((b, i) => {
                  const val = b[metric]
                  const valStr = metric === 'goodsValue' ? fmt(b.goodsValue) : `${b.qty} ${l('шт.', 'pcs', 'gab.')}`
                  return (
                    <div key={i} className="px-5 py-2.5">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-5 shrink-0 text-xs font-mono text-muted-foreground">{i + 1}</span>
                          <span className="truncate text-sm text-foreground">{b.brand}</span>
                        </div>
                        <div className="shrink-0 text-right">
                          <span className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">{valStr}</span>
                          <span className="ml-1.5 text-xs text-muted-foreground">{pct(val, base)}</span>
                        </div>
                      </div>
                      <HBar value={val} max={topBrandMax} color="#10b981" />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        {/* Category breakdown + trend */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">

          {/* Category summary */}
          <div className={sectionCls}>
            <div className={headerCls}>
              <h2 className="text-sm font-semibold text-foreground">{l('По категориям', 'By category', 'Pēc kategorijas')}</h2>
            </div>
            {categorySummary.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">{l('Нет данных', 'No data', 'Nav datu')}</p>
            ) : (
              <div className={bodyPad + ' space-y-3'}>
                {categorySummary.map((c) => {
                  const val = c[metric]
                  const max = categorySummary[0][metric]
                  const color = CAT_COLORS[c.cat] ?? '#94a3b8'
                  return (
                    <div key={c.cat}>
                      <div className="flex items-center justify-between text-sm mb-1">
                        <div className="flex items-center gap-2">
                          <span className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: color }} />
                          <span className="text-foreground">{categoryLabel(c.cat)}</span>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="font-semibold text-foreground">
                            {metric === 'goodsValue' ? fmt(c.goodsValue) : `${c.qty} ${l('шт.', 'pcs', 'gab.')}`}
                          </span>
                          <span className="ml-1.5 text-xs text-muted-foreground">{pct(val, base)}</span>
                        </div>
                      </div>
                      <HBar value={val} max={max} color={color} />
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Stacked bar: category dynamics by month */}
          <div className={sectionCls + ' lg:col-span-2'}>
            <div className={headerCls}>
              <h2 className="text-sm font-semibold text-foreground">
                {l('Динамика по категориям', 'Category trends', 'Kategoriju dinamika')} · {metric === 'goodsValue' ? l('стоимость товаров по месяцам', 'goods value by month', 'preču vērtība pa mēnešiem') : l('единицы по месяцам', 'units by month', 'vienības pa mēnešiem')}
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{l('Первый и последний месяц периода могут быть неполными', 'The first and the last month of the period may be incomplete', 'Perioda pirmais un pēdējais mēnesis var būt nepilns')}</p>
            </div>
            <div className={bodyPad}>
              <StackedBarChart
                data={categoryTrend}
                categories={activeCategories}
                metric={metric}
              />
            </div>
          </div>
        </div>
        </>}

      </div>
    </AdminGate>
  )
}
