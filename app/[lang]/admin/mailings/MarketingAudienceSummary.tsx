'use client';

import React from 'react';
import { useAdminLocale } from '@/lib/use-admin-locale';
import type { MarketingAudienceSummaryData } from '../customers/segments/segment-model';

/**
 * Promotional email audience at a glance (unique addresses, counted by the same rules as the
 * sends: lib/admin/marketing-audience.ts, lib/admin/broadcast-audience.ts). Read-only: consent
 * is never set from here.
 */
export function MarketingAudienceSummary({ summary }: { summary: MarketingAudienceSummaryData | null }): React.ReactElement | null {
    const { l } = useAdminLocale();

    if (!summary) return null;

    const all = summary.audiences.all;
    const items: Array<{ label: string; value: number; hint?: string }> = [
        { label: l('Есть основание для рекламных писем', 'Valid basis for promotional email', 'Ir pamats reklāmas e-pastiem'), value: summary.reachableTotal, hint: l('уникальные адреса', 'unique addresses', 'unikālas adreses') },
        { label: l('Клиенты с согласием', 'Customers with consent', 'Klienti ar piekrišanu'), value: summary.accountsWithConsent, hint: l('promo-уведомления', 'promo notifications', 'promo paziņojumi') },
        {
            label: l('Получат письмо из «Все клиенты»', 'Will get it from “All customers”', 'Saņems no “Visi klienti”'),
            value: all.eligible,
            hint: l(`из ${all.candidates} адресов сегмента`, `of ${all.candidates} segment addresses`, `no ${all.candidates} segmenta adresēm`),
        },
        { label: l('Подписчики без аккаунта', 'Subscribers without account', 'Abonenti bez konta'), value: summary.subscribersWithoutAccount, hint: l(`всего подписчиков ${summary.subscribers}`, `${summary.subscribers} subscribers in total`, `kopā abonentu: ${summary.subscribers}`) },
        { label: l('Ждут подтверждения', 'Awaiting confirmation', 'Gaida apstiprinājumu'), value: summary.pendingConfirmations, hint: l('не в аудитории', 'not in the audience', 'nav auditorijā') },
        { label: l('Исключены opt-out', 'Excluded by opt-out', 'Izslēgti (opt-out)'), value: summary.excludedByOptOut, hint: l(`список: админ ${summary.optOuts.admin}, сами ${summary.optOuts.selfService}, удаление ${summary.optOuts.erasure}`, `list: admin ${summary.optOuts.admin}, self ${summary.optOuts.selfService}, erasure ${summary.optOuts.erasure}`, `saraksts: admin ${summary.optOuts.admin}, paši ${summary.optOuts.selfService}, dzēšana ${summary.optOuts.erasure}`) },
    ];

    return (
        <div className="marketing-audience rounded-lg border border-border bg-muted/40 p-3">
            <p className="marketing-audience__title mb-2 text-xs font-semibold text-foreground">
                {l('Аудитория рекламных писем', 'Promotional email audience', 'Reklāmas e-pastu auditorija')}
            </p>
            <dl className="marketing-audience__grid grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                {items.map((item) => (
                    <div key={item.label} className="marketing-audience__item min-w-0">
                        <dt className="text-[11px] leading-tight text-muted-foreground">{item.label}</dt>
                        <dd className="text-base font-semibold text-foreground">
                            {item.value}
                            {item.hint && <span className="ml-1 text-[11px] font-normal text-muted-foreground">· {item.hint}</span>}
                        </dd>
                    </div>
                ))}
            </dl>
            <p className="marketing-audience__note mt-2 text-[11px] text-muted-foreground">
                {l(
                    'Группы пересекаются и не суммируются. Согласие даёт только сам клиент.',
                    'Groups overlap and are not added up. Only the customer can give consent.',
                    'Grupas pārklājas un netiek summētas. Piekrišanu dod tikai pats klients.'
                )}
            </p>
        </div>
    );
}
