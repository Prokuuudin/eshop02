'use client';

import { ArrowRight } from 'lucide-react';
import Link from '@/components/LocalizedLink';
import InfoHint from '@/components/admin/InfoHint';
import type { OrderMetrics } from '@/lib/admin/dashboard-metrics';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { cn, formatEuro } from '@/lib/utils';

/** Stretches a link over its nearest `relative` ancestor, so a tile may hold an InfoHint beside it. */
export const STRETCHED_LINK =
    'after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring';

/** How the paid revenue is counted; shared by the revenue tiles and the chart of /admin. */
export function useRevenueHint(): string {
    const { l } = useAdminLocale();
    return l(
        'Оплаченные заказы без отменённых, по дате заказа, время Риги, сегодня включено. С НДС и доставкой, после скидок и баллов. Полностью возвращённые заказы исключены, суммы частичных возвратов не вычтены.',
        'Paid orders, cancelled excluded, by order date, Riga time, today included. VAT and delivery included, after discounts and points. Fully refunded orders are excluded, partial return amounts are not deducted.',
        'Apmaksātie pasūtījumi bez atceltajiem, pēc pasūtījuma datuma, Rīgas laiks, ieskaitot šodienu. Ar PVN un piegādi, pēc atlaidēm un punktiem. Pilnībā atmaksātie pasūtījumi izslēgti, daļējas atgriešanas summas nav atskaitītas.'
    );
}

/** The revenue tile of /admin and /account: the last 30 days and five other periods in one row. */
export default function RevenueTile({
    stats,
    placeholder,
    marker,
    icon,
    href,
    labelClassName,
    valueClassName,
    className,
}: {
    /** null = not loaded: the placeholder is shown, never a zero. */
    stats: OrderMetrics | null;
    placeholder: string;
    marker?: string;
    icon?: React.ReactNode;
    href?: string;
    labelClassName: string;
    valueClassName?: string;
    className: string;
}): React.ReactElement {
    const { l, locale } = useAdminLocale();
    const hint = useRevenueHint();
    const label = l('Оплаченная выручка · 30 дней', 'Paid revenue · 30 days', 'Apmaksātie ieņēmumi · 30 dienas');
    const money = (value: number | undefined): string => (value === undefined ? placeholder : formatEuro(value, locale));
    const periods: [string, number | undefined][] = [
        [l('Сегодня', 'Today', 'Šodien'), stats?.todayRevenue],
        [l('Вчера', 'Yesterday', 'Vakar'), stats?.yesterdayRevenue],
        [l('7 дней', '7 days', '7 dienas'), stats?.last7DaysRevenue],
        [l('Этот месяц', 'This month', 'Šis mēnesis'), stats?.monthRevenue],
        [l('Всё время', 'All time', 'Viss laiks'), stats?.revenue],
    ];

    return (
        <div className={cn('group relative flex flex-col justify-between gap-3 border border-border shadow-sm transition-all hover:shadow-md', className)}>
            <div className="flex items-center gap-3">
                {icon}
                <div className="min-w-0 flex-1">
                    <div className={cn('flex items-center gap-1.5 text-muted-foreground', labelClassName)}>
                        {marker && <span aria-hidden="true">{marker}</span>}
                        {href ? <Link href={href} className={STRETCHED_LINK}>{label}</Link> : <span>{label}</span>}
                        <InfoHint label={label} text={hint} />
                    </div>
                    <p className={cn('mt-0.5 text-4xl font-bold leading-tight tabular-nums text-foreground', valueClassName)}>{money(stats?.last30Days.revenue)}</p>
                    {stats && stats.partialReturnOrderCount > 0 && (
                        <p className="text-xs text-amber-700 dark:text-amber-300">
                            {l(
                                `Частичные возвраты не вычтены: ${stats.last30Days.partialReturnOrderCount} за 30 дней, ${stats.partialReturnOrderCount} всего`,
                                `Partial returns not deducted: ${stats.last30Days.partialReturnOrderCount} in 30 days, ${stats.partialReturnOrderCount} in total`,
                                `Daļēja atgriešana nav atskaitīta: 30 dienās – ${stats.last30Days.partialReturnOrderCount}, kopā – ${stats.partialReturnOrderCount}`
                            )}
                        </p>
                    )}
                </div>
                {href && <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-gray-500" />}
            </div>
            <dl className="grid grid-cols-[repeat(auto-fit,minmax(5rem,1fr))] gap-x-3 gap-y-2 border-t border-border pt-2.5">
                {periods.map(([period, value]) => (
                    <div key={period} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">{period}</dt>
                        <dd className="text-sm font-semibold tabular-nums text-foreground">{money(value)}</dd>
                    </div>
                ))}
            </dl>
        </div>
    );
}
