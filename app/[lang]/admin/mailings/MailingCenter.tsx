'use client';

import { useState } from 'react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAdminLocale } from '@/lib/use-admin-locale';
import type { MailingScenario, MailingStart } from './mailing-model';
import { useMarketingEmailComposer } from './useMarketingEmailComposer';
import { MarketingEmailComposer } from './MarketingEmailComposer';
import { NotificationComposer } from './NotificationComposer';

function MarketingScenario({ start }: { start: MailingStart }): React.ReactElement {
    const state = useMarketingEmailComposer({ audience: start.audience, segment: start.segment });
    return <MarketingEmailComposer state={state} />;
}

/**
 * Unified mailings centre, «Создать рассылку». Offers only the scenarios the server allowed
 * (page.tsx); the APIs behind each scenario keep their own permission checks.
 */
export default function MailingCenter({ canMarketingEmail, canNotify, start }: {
    canMarketingEmail: boolean
    canNotify: boolean
    start: MailingStart
}): React.ReactElement {
    const { l } = useAdminLocale();
    const [scenario, setScenario] = useState<MailingScenario | null>(start.scenario);
    const scenarios: { value: MailingScenario; title: string; hint: string }[] = [
        ...(canMarketingEmail ? [{
            value: 'marketing' as const,
            title: l('Рекламное письмо', 'Marketing email', 'Reklāmas e-pasts'),
            hint: l(
                'Только email: все подписчики рекламных писем, в том числе без аккаунта, сегмент или выбранные адреса. Письмо из блоков: текст, изображения, кнопки.',
                'Email only: all promotional email subscribers, including those without an account, a segment or picked addresses. A letter built from blocks: text, images, buttons.',
                'Tikai e-pasts: visi reklāmas e-pastu abonenti, arī bez konta, segments vai izvēlētas adreses. Vēstule no blokiem: teksts, attēli, pogas.'
            ),
        }] : []),
        ...(canNotify ? [{
            value: 'notification' as const,
            title: l('Уведомление клиентам', 'Client notification', 'Paziņojums klientiem'),
            hint: l(
                'Клиенты с аккаунтом: личный кабинет и/или email, типы info, success, warning, promo. Внутренняя ссылка и вложения.',
                'Clients with an account: the account and/or email, types info, success, warning, promo. Internal link and attachments.',
                'Klienti ar kontu: konts un/vai e-pasts, tipi info, success, warning, promo. Iekšēja saite un pielikumi.'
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
                    {canMarketingEmail && (
                        <section hidden={scenario !== 'marketing'} className="rounded-xl border border-border bg-card p-5">
                            <MarketingScenario start={start} />
                        </section>
                    )}
                    {canNotify && (
                        <section hidden={scenario !== 'notification'}>
                            <NotificationComposer start={{ type: start.type, filter: start.filter }} />
                        </section>
                    )}
                </>
            )}
        </main>
    );
}
