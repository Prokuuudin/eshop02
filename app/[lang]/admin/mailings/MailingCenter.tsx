'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { marketingAudiences, type MailingScenario, type MailingStart } from './mailing-model';
import { useMarketingEmailComposer } from './useMarketingEmailComposer';
import { MarketingEmailComposer } from './MarketingEmailComposer';
import { ServiceNotificationComposer } from './ServiceNotificationComposer';
import { CreateSchedule, ScheduleMode } from './scheduled/CreateSchedule';
import { MailingsTabs, useMailingScheduling } from './MailingsTabs';
import { DraftStatusBar, copyDraftName } from './DraftStatusBar';
import { useDraftPersistence, useLateBridge } from './useDraftPersistence';
import { copyAudienceHint, marketingDraftContent, type DraftSeed, type OpenedDraft } from './draft-model';
import { MailingsHelp } from './MailingsHelp';

function MarketingScenario({ start, canMarketingEmail, canNotify, opened, seed, active, onDraft }: {
    start: MailingStart
    canMarketingEmail: boolean
    canNotify: boolean
    opened: OpenedDraft | null
    /** A new mailing from a template (stage 4c). */
    seed: DraftSeed | null
    active: boolean
    onDraft: (id: string) => void
}): React.ReactElement {
    const { l } = useAdminLocale();
    const late = useLateBridge();
    const canSchedule = useMailingScheduling();
    const [planned, setPlanned] = useState(false);
    const [scheduling, setScheduling] = useState(false);
    const saved = opened?.content ?? seed?.content ?? null;
    // A saved or copied mailing without an audience (Д1) and one from a template start with none
    // chosen: the default audience is offered only to a new, empty form.
    const state = useMarketingEmailComposer(
        { audience: saved && !saved.audience ? null : start.audience, segment: start.segment, promoFilter: start.promoFilter },
        canMarketingEmail,
        { content: saved, send: late.bridge },
    );
    const { draft, account } = state;
    const content = useMemo(() => marketingDraftContent({
        subject: draft.subject, doc: draft.doc, type: 'promo', channel: account.channel, card: account.card, attachments: account.attachments,
        audience: state.audience, segment: state.segment, emails: [...state.manualSelected], userIds: [...account.selectedIds], filter: account.filter,
    }), [draft.subject, draft.doc, account.channel, account.card, account.attachments, state.audience, state.segment, state.manualSelected, account.selectedIds, account.filter]);
    const persistence = useDraftPersistence({
        scenario: 'marketing', opened, seedName: seed?.name, content, active,
        warning: l(
            'Изменения ещё не сохранены в черновик. Уйти со страницы и потерять их?',
            'The changes are not saved to the draft yet. Leave the page and lose them?',
            'Izmaiņas vēl nav saglabātas melnrakstā. Pamest lapu un tās zaudēt?'
        ),
        copyName: (name) => copyDraftName(name, l),
    });
    useEffect(() => { late.connect(persistence.bridge); }, [late, persistence.bridge]);
    const draftId = persistence.state.id;
    useEffect(() => { if (draftId) onDraft(draftId); }, [draftId, onDraft]);
    return (
        <div className="space-y-5">
            <DraftStatusBar draft={persistence} idPrefix="mailing-marketing" canTest={canMarketingEmail} />
            {canSchedule && !persistence.readonly && <ScheduleMode planned={planned} setPlanned={setPlanned} disabled={state.busy || scheduling} />}
            <MarketingEmailComposer state={state} canMarketingEmail={canMarketingEmail} canNotify={canNotify}
                locked={state.busy || persistence.readonly || scheduling} planned={canSchedule && planned} />
            {canSchedule && planned && <CreateSchedule key={content.audience?.kind ?? 'none'} draft={persistence} disabled={state.busy}
                setBusy={setScheduling} />}
        </div>
    );
}

/**
 * Unified mailings centre, «Создать рассылку»: «Рекламная рассылка» and «Служебное уведомление».
 * Offers only the scenarios and audiences the server allowed (page.tsx); the APIs behind them keep
 * their own permission checks, and the audience decides which one is called.
 */
export default function MailingCenter({ canMarketingEmail, canNotify, start, opened, seed, copied, draftMissing, templateMissing }: {
    canMarketingEmail: boolean
    canNotify: boolean
    start: MailingStart
    /** The draft named by `?draft=<id>`, if the caller may hold it (stage 4b). */
    opened: OpenedDraft | null
    copied: boolean
    /** `?draft=<id>` named a draft that does not exist or is not the caller's. */
    draftMissing: boolean
    /** `?template=<id>` (stage 4c): the template's content as a new mailing. */
    seed: DraftSeed | null
    /** `?template=<id>` named a template that does not exist or that the caller may not send. */
    templateMissing: boolean
}): React.ReactElement {
    const { l } = useAdminLocale();
    const [scenario, setScenario] = useState<MailingScenario | null>(opened?.scenario ?? seed?.scenario ?? start.scenario);
    // A saved draft keeps its scenario, and so does a mailing from a template (its kind decides
    // it): «Новая рассылка» starts an empty form instead.
    const [draftScenario, setDraftScenario] = useState<MailingScenario | null>(opened?.scenario ?? seed?.scenario ?? null);
    const onMarketingDraft = useCallback(() => setDraftScenario('marketing'), []);
    const onServiceDraft = useCallback(() => setDraftScenario('notification'), []);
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
                <MailingsTabs current="create" />
                <MailingsHelp />
                <p className="mt-2 text-sm text-muted-foreground">
                    {l(
                        'Создание рассылки. Проверьте получателей, содержимое и предпросмотр — отменить отправленное сообщение нельзя.',
                        'Create a mailing. Review recipients, content and the preview — a sent message cannot be recalled.',
                        'Izsūtnes izveide. Pārbaudiet saņēmējus, saturu un priekšskatījumu — nosūtītu ziņu atsaukt nevar.'
                    )}
                </p>
            </div>

            {copied && opened && (
                <p role="status" className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                    {copyAudienceHint(!!opened.content.audience, l)}
                </p>
            )}
            {draftMissing && (
                <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                    {l('Черновик не найден: он удалён или у вас нет к нему доступа. Открыта новая рассылка.', 'The draft was not found: it was deleted or you have no access to it. A new mailing is open.', 'Melnraksts nav atrasts: tas ir dzēsts vai jums nav piekļuves. Atvērta jauna izsūtne.')}
                </p>
            )}
            {templateMissing && (
                <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                    {l('Шаблон не найден или недоступен для отправки. Открыта новая рассылка.', 'The template was not found or cannot be sent by you. A new mailing is open.', 'Veidne nav atrasta vai jums nav pieejama sūtīšanai. Atvērta jauna izsūtne.')}
                </p>
            )}
            {seed && (
                <p role="status" className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                    {l(
                        `Новая рассылка из шаблона «${seed.name || 'Без названия'}». Это независимая копия: изменения или удаление шаблона её не затронут. Выберите получателей; черновик сохранится автоматически.`,
                        `A new mailing from the template «${seed.name || 'Untitled'}». It is an independent copy: changing or deleting the template does not affect it. Choose the recipients; the draft is saved automatically.`,
                        `Jauna izsūtne no veidnes «${seed.name || 'Bez nosaukuma'}». Tā ir neatkarīga kopija: veidnes maiņa vai dzēšana to neietekmē. Izvēlieties saņēmējus; melnraksts tiks saglabāts automātiski.`
                    )}
                </p>
            )}
            {scenarios.length === 0 ? (
                <p role="alert" className="rounded-md border border-border bg-muted/40 p-4 text-sm">
                    {l('Отправка рассылок для вашей учётной записи недоступна. Если вам нужно отправлять письма или уведомления, обратитесь к ответственному администратору.',
                        'Sending is unavailable for your account. Ask the administrator responsible for mailings if you need to send emails or notifications.',
                        'Jūsu kontā sūtīšana nav pieejama. Ja jums jāsūta vēstules vai paziņojumi, sazinieties ar par izsūtnēm atbildīgo administratoru.')}
                </p>
            ) : (
                <>
                    <fieldset className="mailing-center__scenario">
                        <legend className="mb-2 text-sm font-medium">{l('Что отправляем', 'What to send', 'Ko sūtām')}</legend>
                        <RadioGroup value={scenario ?? undefined} disabled={draftScenario !== null} onValueChange={(v) => setScenario(v as MailingScenario)} className="grid gap-3 md:grid-cols-2">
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
                    {draftScenario !== null && (
                        <p className="-mt-4 text-xs text-muted-foreground">
                            {l('Вид сохранённого черновика не меняется. Для другого вида начните «Новую рассылку».', 'A saved draft keeps its kind. For another kind start a «New mailing».', 'Saglabāta melnraksta veids nemainās. Citam veidam sāciet «Jaunu izsūtni».')}
                        </p>
                    )}

                    {/* Both stay mounted while switching, so a draft in one is not lost. */}
                    {canMarketing && (
                        <section hidden={scenario !== 'marketing'} className="rounded-xl border border-border bg-card p-5">
                            <MarketingScenario start={start} canMarketingEmail={canMarketingEmail} canNotify={canNotify}
                                opened={opened?.scenario === 'marketing' ? opened : null} seed={seed?.scenario === 'marketing' ? seed : null}
                                active={scenario === 'marketing'} onDraft={onMarketingDraft} />
                        </section>
                    )}
                    {canNotify && (
                        <section hidden={scenario !== 'notification'} className="rounded-xl border border-border bg-card p-5">
                            <ServiceNotificationComposer start={{ type: start.type, filter: start.serviceFilter }}
                                opened={opened?.scenario === 'notification' ? opened : null} seed={seed?.scenario === 'notification' ? seed : null}
                                active={scenario === 'notification'} onDraft={onServiceDraft} />
                        </section>
                    )}
                </>
            )}
        </main>
    );
}
