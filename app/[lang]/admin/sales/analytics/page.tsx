'use client';

import { useEffect, useState } from 'react';
import Link from '@/components/LocalizedLink';
import { Button } from '@/components/ui/button';
import { ArrowRight } from 'lucide-react';
import AdminGate from '@/components/admin/AdminGate';
import type { SalesAnalytics } from '@/lib/admin/dashboard-metrics';
import RevenueBarChart from '../../RevenueBarChart';
import { formatEuro } from '@/lib/utils';
import { useAdminLocale } from '@/lib/use-admin-locale';

type Period = '7d' | '30d' | '90d' | 'all';

const dayLabel = (isoDate: string): string => {
    const [, m, d] = isoDate.split('-');
    return `${d}.${m}`;
};

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
    return (
        <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 text-2xl font-bold text-foreground">{value}</p>
            {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
        </div>
    );
}

export default function SalesAnalyticsPage(): React.ReactElement {
    const { locale, l } = useAdminLocale();
    const formatMoney = (value: number) => formatEuro(value, locale);
    const [period, setPeriod] = useState<Period>('30d');
    // Kept with its period: the figures of one period must never stand under the name of another.
    const [loaded, setLoaded] = useState<{ period: Period; data: SalesAnalytics | null } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        fetch(`/api/admin/sales/analytics?period=${period}`, { signal: controller.signal, cache: 'no-store' })
            .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`status_${res.status}`))))
            .then((data: SalesAnalytics) => setLoaded({ period, data }))
            .catch((e) => { if ((e as Error).name !== 'AbortError') setLoaded({ period, data: null }); });
        return () => controller.abort();
    }, [period]);

    const loading = loaded?.period !== period;
    const data = loading ? null : loaded.data;
    const pending = loading ? '…' : '—';
    const empty = loading
        ? l('Загрузка…', 'Loading…', 'Ielāde…')
        : data
            ? l('Нет оплаченных заказов за выбранный период', 'No paid orders for selected period', 'Nav apmaksātu pasūtījumu izvēlētajā periodā')
            : l('Не удалось загрузить данные', 'Failed to load data', 'Neizdevās ielādēt datus');

    const hasSales = Boolean(data?.paidOrderCount);
    const chart = hasSales && data ? data.chart : [];
    const topProducts = data?.topProducts ?? [];
    const topCategories = data?.topCategories ?? [];

    const linesNote = l(
        'По ценам позиций в заказах, без доставки, скидок на заказ и баллов. Количество — за вычетом возвратов, суммы возвратов не вычтены',
        'At order line prices, without delivery, order discounts and points. Quantities are net of returns, refunded amounts are not deducted',
        'Pēc pasūtījuma pozīciju cenām, bez piegādes, pasūtījuma atlaidēm un punktiem. Daudzums ir bez atgrieztajām precēm, atmaksātās summas nav atskaitītas',
    );

    const PERIOD_OPTIONS: { value: Period; label: string }[] = [
        { value: '7d', label: l('7 дней', '7 days', '7 dienas') },
        { value: '30d', label: l('30 дней', '30 days', '30 dienas') },
        { value: '90d', label: l('90 дней', '90 days', '90 dienas') },
        { value: 'all', label: l('Всё время', 'All time', 'Viss periods') },
    ];

    return (
        <AdminGate access="full">
            <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                        <h1 className="text-2xl font-bold text-foreground">
                            {l('Аналитика продаж', 'Sales analytics', 'Pārdošanas analītika')}
                        </h1>
                        <p className="mt-1 text-sm text-muted-foreground">
                            {l(
                                'Продажи интернет-магазина по дате заказа, включая сегодня, время Риги. Без отменённых заказов. Выручка — с НДС и доставкой',
                                'Online shop sales by order date, including today, Riga time. Cancelled orders excluded. Revenue includes VAT and delivery',
                                'Interneta veikala pārdošana pēc pasūtījuma datuma, ieskaitot šodienu, Rīgas laiks. Bez atceltajiem pasūtījumiem. Ieņēmumi ar PVN un piegādi',
                            )}
                        </p>
                        {data && data.partialReturnOrderCount > 0 && (
                            <p className="mt-1 text-sm text-amber-700 dark:text-amber-400">
                                {l(
                                    `Заказов с возвратом товаров: ${data.partialReturnOrderCount}. Сумма возврата не вычтена из выручки`,
                                    `Orders with returned goods: ${data.partialReturnOrderCount}. The refunded amount is not deducted from revenue`,
                                    `Pasūtījumi ar preču atgriešanu: ${data.partialReturnOrderCount}. Atmaksātā summa nav atskaitīta no ieņēmumiem`,
                                )}
                            </p>
                        )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                    <Button asChild variant="outline"><Link
                        href="/admin/sales/breakdown"
                    >
                        {l('Товары и категории', 'Products and categories', 'Produkti un kategorijas')} <ArrowRight aria-hidden="true" />
                    </Link></Button>
                    <div className="flex rounded-lg border border-border bg-card p-1">
                        {PERIOD_OPTIONS.map((opt) => (
                            <button
                                key={opt.value}
                                type="button"
                                onClick={() => setPeriod(opt.value)}
                                className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                                    period === opt.value
                                        ? 'bg-emerald-600 text-white'
                                        : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                    </div>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                    <KpiCard
                        label={l('Оплаченная выручка', 'Paid revenue', 'Apmaksātie ieņēmumi')}
                        value={data ? formatMoney(data.revenue) : pending}
                    />
                    <KpiCard
                        label={l('Заказы без отменённых', 'Orders, cancelled excluded', 'Pasūtījumi bez atceltajiem')}
                        value={data ? String(data.orderCount) : pending}
                        sub={data ? `${l('из них оплачено', 'of them paid', 'no tiem apmaksāti')}: ${data.paidOrderCount}` : undefined}
                    />
                    <KpiCard
                        label={l('Средний чек', 'Average order', 'Vidējais pasūtījums')}
                        value={data ? formatMoney(data.avgOrderValue) : pending}
                        sub={l('По оплаченным заказам', 'Paid orders only', 'Tikai apmaksātie pasūtījumi')}
                    />
                    <KpiCard
                        label={l('Покупателей', 'Customers', 'Pircēji')}
                        value={data ? String(data.uniqueCustomers) : pending}
                        sub={l('С оплаченными заказами', 'With paid orders', 'Ar apmaksātiem pasūtījumiem')}
                    />
                </div>

                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    <div className="rounded-xl border border-border bg-card p-4">
                        <h2 className="mb-4 text-sm font-semibold text-foreground">
                            {l('Оплаченная выручка по дням заказа', 'Paid revenue by order day', 'Apmaksātie ieņēmumi pēc pasūtījuma dienas')}
                        </h2>
                        {chart.length === 0 ? (
                            <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
                        ) : (
                            <RevenueBarChart data={chart.map((day) => ({ label: dayLabel(day.date), value: day.revenue }))} color="#059669" locale={locale} />
                        )}
                    </div>

                    <div className="rounded-xl border border-border bg-card p-4">
                        <h2 className="mb-4 text-sm font-semibold text-foreground">
                            {l('Оплаченные заказы по дням', 'Paid orders by day', 'Apmaksātie pasūtījumi pa dienām')}
                        </h2>
                        {chart.length === 0 ? (
                            <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
                        ) : (
                            <RevenueBarChart data={chart.map((day) => ({ label: dayLabel(day.date), value: day.orderCount }))} unit="count" color="#3b82f6" locale={locale} />
                        )}
                    </div>
                </div>

                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    <div className="rounded-xl border border-border bg-card">
                        <div className="border-b border-border px-4 py-3">
                            <h2 className="text-sm font-semibold text-foreground">
                                {l('Топ товаров по стоимости', 'Top products by goods value', 'Populārākie produkti pēc preču vērtības')}
                            </h2>
                            <p className="mt-0.5 text-xs text-muted-foreground">{linesNote}</p>
                        </div>
                        {topProducts.length === 0 ? (
                            <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
                        ) : (
                            <div className="divide-y divide-border">
                                {topProducts.map((p, i) => (
                                    <div key={i} className="flex items-center gap-3 px-4 py-2.5">
                                        <span className="w-5 shrink-0 text-xs text-muted-foreground">{i + 1}</span>
                                        <span className="flex-1 truncate text-sm text-foreground">
                                            {p.title}
                                        </span>
                                        <span className="shrink-0 text-xs text-muted-foreground">×{p.qty}</span>
                                        <span className="w-24 shrink-0 text-right text-sm font-medium text-emerald-600">
                                            {formatMoney(p.revenue)}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="rounded-xl border border-border bg-card">
                        <div className="border-b border-border px-4 py-3">
                            <h2 className="text-sm font-semibold text-foreground">
                                {l('Стоимость товаров по категориям', 'Goods value by category', 'Preču vērtība pa kategorijām')}
                            </h2>
                            <p className="mt-0.5 text-xs text-muted-foreground">{linesNote}</p>
                        </div>
                        {topCategories.length === 0 ? (
                            <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
                        ) : (
                            <div className="divide-y divide-border">
                                {topCategories.map((c, i) => {
                                    const maxRev = topCategories[0]?.revenue || 1;
                                    const pct = Math.round((c.revenue / maxRev) * 100);
                                    return (
                                        <div key={i} className="px-4 py-2.5">
                                            <div className="mb-1 flex items-center justify-between">
                                                <span className="text-sm capitalize text-foreground">
                                                    {c.cat}
                                                </span>
                                                <span className="text-sm font-medium text-emerald-600">
                                                    {formatMoney(c.revenue)}
                                                </span>
                                            </div>
                                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                                <div
                                                    className="h-full rounded-full bg-emerald-500"
                                                    style={{ width: `${pct}%` }}
                                                />
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </AdminGate>
    );
}
