'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import Link from '@/components/LocalizedLink'
import AdminGate from '@/components/admin/AdminGate'
import type { PromoAnalytics } from '@/lib/admin/analytics-metrics'
import { useAdminLocale } from '@/lib/use-admin-locale'

type Period = '7d' | '30d' | '90d' | 'all'

export default function AdminMarketingAnalyticsPage(): React.ReactElement {
  const { language, locale, l } = useAdminLocale()
  const formatEur = useCallback((amount: number): string => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(amount), [locale])
  const periods: { value: Period; label: string }[] = [
    { value: '7d', label: l('7 дней', '7 days', '7 dienas') },
    { value: '30d', label: l('30 дней', '30 days', '30 dienas') },
    { value: '90d', label: l('90 дней', '90 days', '90 dienas') },
    { value: 'all', label: l('Всё время', 'All time', 'Viss periods') },
  ]
  const [period, setPeriod] = useState<Period>('30d')
  const [data, setData] = useState<PromoAnalytics | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  const load = useCallback((signal: AbortSignal) => {
    fetch(`/api/admin/marketing/analytics?period=${period}`, { signal, cache: 'no-store' })
      .then((res) => res.ok ? res.json() : Promise.reject(new Error(`status_${res.status}`)))
      .then((json: PromoAnalytics) => { setData(json); setError(false) })
      .catch((e: Error) => { if (e.name !== 'AbortError') setError(true) })
      .finally(() => { if (!signal.aborted) setLoading(false) })
  }, [period])

  useEffect(() => { const controller = new AbortController(); load(controller.signal); return () => controller.abort() }, [load, reloadKey])
  const categories = useMemo(() => {
    const labels: Record<string, string> = {
      hair: l('Волосы', 'Hair', 'Mati'), face: l('Лицо', 'Face', 'Seja'),
      body: l('Тело', 'Body', 'Ķermenis'), nails: l('Ногти', 'Nails', 'Nagi'),
      equipment: l('Аксессуары и инструменты', 'Accessories and tools', 'Aksesuāri un instrumenti'),
      '—': l('Без категории', 'Uncategorized', 'Bez kategorijas'),
    }
    return data?.categories.map((row) => ({ ...row, label: labels[row.cat] ?? row.cat })) ?? []
  }, [data, l])

  return <AdminGate><main className="w-full space-y-6 py-4">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div><h1 className="text-2xl font-bold text-foreground">{l('Аналитика промокодов', 'Promo code analytics', 'Promokodu analītika')}</h1><p className="mt-1 text-sm text-muted-foreground">{l('Только оплаченные заказы, по дате заказа, включая сегодня, время Риги. Скидки кампаний и ручные скидки сюда не входят: у таких заказов нет промокода', 'Paid orders only, by order date, including today, Riga time. Campaign and manual discounts are not included: such orders have no promo code', 'Tikai apmaksātie pasūtījumi pēc pasūtījuma datuma, ieskaitot šodienu, Rīgas laiks. Kampaņu un manuālās atlaides nav iekļautas: šādiem pasūtījumiem nav promokoda')}</p></div>
      <div className="flex rounded-lg border border-border bg-card p-1" aria-label={l('Период отчёта', 'Report period', 'Pārskata periods')}>
        {periods.map((item) => <button key={item.value} type="button" onClick={() => { if (item.value !== period) { setLoading(true); setError(false); setPeriod(item.value) } }} aria-pressed={period === item.value} className={`rounded-md px-3 py-1.5 text-sm transition-colors ${period === item.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>{item.label}</button>)}
      </div>
    </div>

    {loading ? <div className="rounded-xl border border-dashed border-border p-12 text-center text-sm text-muted-foreground" role="status">{l('Загрузка отчёта…', 'Loading report…', 'Ielādē pārskatu…')}</div>
    : error ? <div className="rounded-xl border border-red-200 bg-red-50 p-8 text-center dark:border-red-900 dark:bg-red-950/20"><p className="font-medium text-red-800 dark:text-red-300">{l('Не удалось загрузить аналитику', 'Failed to load analytics', 'Neizdevās ielādēt analītiku')}</p><p className="mt-1 text-sm text-red-700 dark:text-red-400">{l('Проверьте соединение и попробуйте снова.', 'Check your connection and try again.', 'Pārbaudiet savienojumu un mēģiniet vēlreiz.')}</p><button type="button" onClick={() => { setLoading(true); setError(false); setReloadKey((key) => key + 1) }} className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground">{l('Повторить', 'Retry', 'Mēģināt vēlreiz')}</button></div>
    : !data || data.promoOrderCount === 0 ? <EmptyAnalytics paidOrders={data?.paidOrderCount ?? 0} l={l} formatEur={formatEur} />
    : <>
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-label={l('Основные показатели', 'Key metrics', 'Galvenie rādītāji')}>
        <Metric label={l('Оплаченных заказов с промокодом', 'Paid orders with a promo code', 'Apmaksātie pasūtījumi ar promokodu')} value={String(data.promoOrderCount)} hint={l(`${data.promoOrderShare.toFixed(1)}% из ${data.paidOrderCount} оплаченных заказов`, `${data.promoOrderShare.toFixed(1)}% of ${data.paidOrderCount} paid orders`, `${data.promoOrderShare.toFixed(1)}% no ${data.paidOrderCount} apmaksātiem pasūtījumiem`)} />
        <Metric label={l('Выручка заказов с промокодом', 'Revenue of orders with a promo code', 'Ieņēmumi no pasūtījumiem ar promokodu')} value={formatEur(data.promoRevenue)} hint={l(`Средний чек ${formatEur(data.avgOrderValue)}`, `Average order ${formatEur(data.avgOrderValue)}`, `Vidējais pasūtījums ${formatEur(data.avgOrderValue)}`)} />
        <Metric label={l('Скидки по промокодам', 'Promo code discounts', 'Promokodu atlaides')} value={formatEur(data.discounts)} hint={l(`${data.discountShareOfGoods.toFixed(1)}% от стоимости товаров в этих заказах`, `${data.discountShareOfGoods.toFixed(1)}% of the goods value in these orders`, `${data.discountShareOfGoods.toFixed(1)}% no preču vērtības šajos pasūtījumos`)} accent="text-primary" />
        <Metric label={l('Средняя скидка в заказе', 'Average discount per order', 'Vidējā atlaide pasūtījumā')} value={`${data.avgDiscountPercent.toFixed(1)}%`} hint={l('от стоимости товаров до скидки', 'of the goods value before discount', 'no preču vērtības pirms atlaides')} />
      </section>

      <section className="overflow-hidden rounded-xl border border-border bg-card"><div className="border-b border-border px-5 py-4"><h2 className="font-semibold">{l('Заказы по промокодам', 'Orders by promo code', 'Pasūtījumi pēc promokodiem')}</h2></div><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground"><th className="px-5 py-3 font-medium">{l('Код', 'Code', 'Kods')}</th><th className="px-5 py-3 font-medium">{l('Заказы', 'Orders', 'Pasūtījumi')}</th><th className="px-5 py-3 font-medium">{l('Выручка', 'Revenue', 'Ieņēmumi')}</th><th className="px-5 py-3 font-medium">{l('Скидки', 'Discounts', 'Atlaides')}</th><th className="px-5 py-3 font-medium">{l('Средний чек', 'Average order', 'Vidējais pasūtījums')}</th></tr></thead><tbody className="divide-y divide-border">{data.codes.map((row) => <tr key={row.code} className="hover:bg-muted/40"><td className="px-5 py-3 font-mono font-semibold">{row.code}</td><td className="px-5 py-3">{row.orderCount}</td><td className="px-5 py-3 font-medium text-emerald-600 dark:text-emerald-400">{formatEur(row.revenue)}</td><td className="px-5 py-3 text-primary">{formatEur(row.discounts)}</td><td className="px-5 py-3">{formatEur(row.avgOrderValue)}</td></tr>)}</tbody></table></div></section>

      {categories.length > 0 && <section className="rounded-xl border border-border bg-card"><div className="border-b border-border px-5 py-4"><h2 className="font-semibold">{l('Товары в заказах с промокодом', 'Goods in orders with a promo code', 'Preces pasūtījumos ar promokodu')}</h2><p className="mt-0.5 text-xs text-muted-foreground">{l('Все товары этих заказов за вычетом возвратов. На какие из них подействовал промокод, заказ не хранит', 'All goods of these orders net of returns. The order does not store which of them the promo code covered', 'Visas šo pasūtījumu preces bez atgrieztajām. Pasūtījumā netiek glabāts, uz kurām no tām promokods attiecās')}</p></div><div className="space-y-3 p-5">{categories.map((row) => { const max = categories[0]?.qty || 1; return <div key={row.cat}><div className="mb-1 flex justify-between gap-3 text-sm"><span className="font-medium">{row.label}</span><span className="text-muted-foreground">{l(`${row.qty} ед.`, `${row.qty} items`, `${row.qty} vien.`)}</span></div><div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${Math.round(row.qty / max * 100)}%` }} /></div></div>})}</div></section>}

      <section className="overflow-hidden rounded-xl border border-border bg-card"><div className="border-b border-border px-5 py-4"><h2 className="font-semibold">{l('Последние оплаченные заказы с промокодом', 'Latest paid orders with promo codes', 'Jaunākie apmaksātie pasūtījumi ar promokodiem')}</h2></div><div className="divide-y divide-border">{data.recentOrders.map((order) => <Link key={order.id} href={`/admin/orders?search=${encodeURIComponent(order.id)}`} className="flex flex-col justify-between gap-2 px-5 py-3 hover:bg-muted/40 sm:flex-row sm:items-center"><div className="flex flex-wrap items-center gap-3"><span className="font-mono text-xs text-muted-foreground">{order.id}</span><span className="text-sm">{order.email}</span></div><div className="flex flex-wrap items-center gap-4 text-sm"><span className="font-mono font-semibold text-primary">{order.promoCode}</span><span>{formatEur(order.total)}</span><span className="font-medium text-red-600 dark:text-red-400">−{formatEur(order.discount)}</span><time className="text-xs text-muted-foreground" dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleDateString(language === 'ru' ? 'ru-RU' : language === 'lv' ? 'lv-LV' : 'en-US')}</time></div></Link>)}</div></section>
    </>}
  </main></AdminGate>
}

function Metric({ label, value, hint, accent = 'text-foreground' }: { label: string; value: string; hint: string; accent?: string }): React.ReactElement {
  return <div className="rounded-xl border border-border bg-card p-5"><p className="mb-1 text-xs text-muted-foreground">{label}</p><p className={`text-2xl font-bold sm:text-3xl ${accent}`}>{value}</p><p className="mt-1 text-xs text-muted-foreground">{hint}</p></div>
}

type Localize = (ru: string, en: string, lv: string) => string

function EmptyAnalytics({ paidOrders, l, formatEur }: { paidOrders: number; l: Localize; formatEur: (amount: number) => string }): React.ReactElement {
  return <div className="space-y-6">
    <section className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-label={l('Основные показатели', 'Key metrics', 'Galvenie rādītāji')}>
      <Metric label={l('Оплаченных заказов с промокодом', 'Paid orders with a promo code', 'Apmaksātie pasūtījumi ar promokodu')} value="0" hint={l(`из ${paidOrders} оплаченных заказов`, `of ${paidOrders} paid orders`, `no ${paidOrders} apmaksātiem pasūtījumiem`)} />
      <Metric label={l('Выручка заказов с промокодом', 'Revenue of orders with a promo code', 'Ieņēmumi no pasūtījumiem ar promokodu')} value={formatEur(0)} hint={l('Здесь появится средний чек', 'The average order will appear here', 'Šeit tiks parādīts vidējais pasūtījums')} />
      <Metric label={l('Скидки по промокодам', 'Promo code discounts', 'Promokodu atlaides')} value={formatEur(0)} hint={l('Здесь появится доля от стоимости товаров', 'The share of goods value will appear here', 'Šeit tiks parādīta daļa no preču vērtības')} accent="text-primary" />
      <Metric label={l('Средняя скидка в заказе', 'Average discount per order', 'Vidējā atlaide pasūtījumā')} value="—" hint={l('от стоимости товаров до скидки', 'of the goods value before discount', 'no preču vērtības pirms atlaides')} />
    </section>

    <section className="rounded-xl border border-primary/20 bg-primary/5 p-6 sm:flex sm:items-center sm:justify-between sm:gap-6">
      <div><h2 className="font-semibold text-foreground">{l('За выбранный период нет оплаченных заказов с промокодом', 'No paid orders with a promo code in the selected period', 'Izvēlētajā periodā nav apmaksātu pasūtījumu ar promokodu')}</h2><p className="mt-1 max-w-2xl text-sm text-muted-foreground">{l('После первого оплаченного заказа с промокодом здесь появятся выручка, сумма скидок и заказы по каждому коду.', 'After the first paid order with a promo code, this page will show revenue, total discounts, and orders by code.', 'Pēc pirmā apmaksātā pasūtījuma ar promokodu šeit tiks parādīti ieņēmumi, atlaižu summa un pasūtījumi pēc katra koda.')}</p></div>
      <Link href="/admin/marketing/discounts" className="mt-4 inline-flex shrink-0 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground sm:mt-0">{l('Создать или проверить промокод', 'Create or review a promo code', 'Izveidot vai pārbaudīt promokodu')}</Link>
    </section>

    <section className="grid gap-4 md:grid-cols-3" aria-label={l('Что появится в отчёте', 'What the report will include', 'Kas būs redzams pārskatā')}>
      <PreviewCard badge={l('Будет в отчёте', 'Included in report', 'Būs pārskatā')} exampleLabel={l('Пример данных', 'Sample data', 'Datu piemērs')} title={l('Сравнение промокодов', 'Promo code comparison', 'Promokodu salīdzinājums')} description={l('Заказы, выручка, сумма скидок и средний чек по каждому коду.', 'Orders, revenue, total discounts, and average order value for each code.', 'Pasūtījumi, ieņēmumi, atlaižu summa un vidējā pasūtījuma vērtība katram kodam.')} example={l('WELCOME10 · 24 заказа · €1 840', 'WELCOME10 · 24 orders · €1,840', 'WELCOME10 · 24 pasūtījumi · 1 840 €')} />
      <PreviewCard badge={l('Будет в отчёте', 'Included in report', 'Būs pārskatā')} exampleLabel={l('Пример данных', 'Sample data', 'Datu piemērs')} title={l('Категории товаров', 'Product categories', 'Preču kategorijas')} description={l('Сколько единиц каждой категории купили в заказах с промокодом.', 'How many units of each category were bought in orders with a promo code.', 'Cik vienību no katras kategorijas nopirktas pasūtījumos ar promokodu.')} example={l('Волосы · 48 ед.', 'Hair · 48 items', 'Mati · 48 vien.')} />
      <PreviewCard badge={l('Будет в отчёте', 'Included in report', 'Būs pārskatā')} exampleLabel={l('Пример данных', 'Sample data', 'Datu piemērs')} title={l('Последние применения', 'Latest uses', 'Jaunākie lietojumi')} description={l('Заказ, покупатель, применённый код, итоговая сумма и размер скидки.', 'Order, customer, applied code, final total, and discount amount.', 'Pasūtījums, klients, izmantotais kods, gala summa un atlaides apmērs.')} example="#ORDER · SAVE15 · −€12.40" />
    </section>

    <p className="text-xs text-muted-foreground">{l('В отчёт входят только оплаченные заказы без отменённых. Переключите период выше, если промокоды использовались раньше.', 'Only paid orders are included, cancelled ones are not. Change the period above if promo codes were used earlier.', 'Pārskatā iekļauti tikai apmaksātie pasūtījumi bez atceltajiem. Mainiet periodu augstāk, ja promokodi tika izmantoti agrāk.')}</p>
  </div>
}

function PreviewCard({ title, description, example, badge, exampleLabel }: { title: string; description: string; example: string; badge: string; exampleLabel: string }): React.ReactElement {
  return <article className="rounded-xl border border-dashed border-border bg-card p-5"><p className="text-xs font-medium uppercase tracking-wide text-primary">{badge}</p><h3 className="mt-2 font-semibold text-foreground">{title}</h3><p className="mt-1 text-sm text-muted-foreground">{description}</p><div className="mt-4 rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs text-muted-foreground" aria-label={exampleLabel}>{example}</div></article>
}
