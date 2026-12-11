'use client';

import { useState } from 'react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { marketingAudiences, type MailingScenario, type MailingStart } from './mailing-model';
import { useMarketingEmailComposer } from './useMarketingEmailComposer';
import { MarketingEmailComposer } from './MarketingEmailComposer';
import { ServiceNotificationComposer } from './ServiceNotificationComposer';

function MarketingScenario({ start, canMarketingEmail, canNotify }: { start: MailingStart; canMarketingEmail: boolean; canNotify: boolean }): React.ReactElement {
    const state = useMarketingEmailComposer({ audience: start.audience, segment: start.segment, promoFilter: start.promoFilter }, canMarketingEmail);
    return <MarketingEmailComposer state={state} canMarketingEmail={canMarketingEmail} canNotify={canNotify} />;
}

/**
 * Unified mailings centre, «Создать рассылку»: «Рекламная рассылка» and «Служебное уведомление».
 * Offers only the scenarios and audiences the server allowed (page.tsx); the APIs behind them keep
 * their own permission checks, and the audience decides which one is called.
 */
export default function MailingCenter({ canMarketingEmail, canNotify, start }: {
    canMarketingEmail: boolean
    canNotify: boolean
    start: MailingStart
}): React.ReactElement {
    const { l } = useAdminLocale();
    const [scenario, setScenario] = useState<MailingScenario | null>(start.scenario);
    const canMarketing = marketingAudiences({ canMarketingEmail, canNotify }).length > 0;
    const scenarios: { value: MailingScenario; title: string; hint: string }[] = [
        ...(canMarketing ? [{
            value: 'marketing' as const,
            title: l('Рекламная рассылка', 'Marketing mailing', 'Reklāmas izsūtne'),
            hint: l(
                'Акции, новинки, предложения. Только тем, кто согласился получать рекламу: подписчикам, в том числе без аккаунта (email), или клиентам с аккаунтом (email и/или личный кабинет).',
                'Promotions, new products, offers. Only to those who agreed to receive advertising: subscribers, including those without an account (email), or clients with an account (email and/or the personal account).',
                'Akcijas, jaunumi, piedāvājumi. Tikai tiem, kas piekrituši saņemt reklāmu: abonentiem, arī bez konta (e-pasts), vai klientiem ar kontu (e-pasts un/vai personīgais konts).'
            ),
        }] : []),
        ...(canNotify ? [{
            value: 'notification' as const,
            title: l('Служебное уведомление', 'Service notification', 'Servisa paziņojums'),
            hint: l(
                'Сообщения о заказах, аккаунте, работе магазина — клиентам с аккаунтом по их настройкам уведомлений: email и/или личный кабинет. Не для рекламы.',
                'Messages about orders, the account, how the shop works — to clients with an account by their notification settings: email and/or the personal account. Not for advertising.',
                'Ziņas par pasūtījumiem, kontu, veikala darbu — klientiem ar kontu pēc viņu paziņojumu iestatījumiem: e-pasts un/vai personīgais konts. Ne reklāmai.'
            ),
        }] : []),
    ];

    return (
        <main className="mailing-center w-full space-y-6 py-4 text-foreground">
            <div>
                <h1 className="text-3xl font-bold">{l('Рассылки', 'Mailings', 'Izsūtnes')}</h1>
                <p className="mt-2 text-sm text-muted-foreground">
                    {l(
                        'Создание рассылки. Проверьте получателей, содержимое и предпросмотр — отменить отправленное сообщение нельзя.',
                        'Create a mailing. Review recipients, content and the preview — a sent message cannot be recalled.',
                        'Izsūtnes izveide. Pārbaudiet saņēmējus, saturu un priekšskatījumu — nosūtītu ziņu atsaukt nevar.'
                    )}
                </p>
            </div>

            {scenarios.length === 0 ? (
                <p role="alert" className="rounded-md border border-border bg-muted/40 p-4 text-sm">
                    {l('Нет прав на отправку рассылок.', 'You have no permission to send mailings.', 'Jums nav tiesību sūtīt izsūtnes.')}
                </p>
            ) : (
                <>
                    <fieldset className="mailing-center__scenario">
                        <legend className="mb-2 text-sm font-medium">{l('Что отправляем', 'What to send', 'Ko sūtām')}</legend>
                        <RadioGroup value={scenario ?? undefined} onValueChange={(v) => setScenario(v as MailingScenario)} className="grid gap-3 md:grid-cols-2">
                            {scenarios.map((item) => (
                                <label key={item.value} htmlFor={`mailing-scenario-${item.value}`}
                                    className={`flex cursor-pointer items-start gap-3 rounded-lg border p-4 ${scenario === item.value ? 'border-primary bg-primary/5' : 'border-border bg-card'}`}>
                                    <RadioGroupItem id={`mailing-scenario-${item.value}`} value={item.value} className="mt-1" />
                                    <span>
                                        <span className="block font-medium">{item.title}</span>
                                        <span className="mt-1 block text-xs text-muted-foreground">{item.hint}</span>
                                    </span>
                                </label>
                            ))}
                        </RadioGroup>
                    </fieldset>

                    {/* Both stay mounted while switching, so a draft in one is not lost. */}
                    {canMarketing && (
                        <section hidden={scenario !== 'marketing'} className="rounded-xl border border-border bg-card p-5">
                            <MarketingScenario start={start} canMarketingEmail={canMarketingEmail} canNotify={canNotify} />
                        </section>
                    )}
                    {canNotify && (
                        <section hidden={scenario !== 'notification'} className="rounded-xl border border-border bg-card p-5">
                            <ServiceNotificationComposer start={{ type: start.type, filter: start.serviceFilter }} />
                        </section>
                    )}
                </>
            )}
        </main>
    );
}
