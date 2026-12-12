'use client';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { NOTIFICATION_ACCENT } from '@/lib/mailings/render-email';
import { BROADCAST_MAX_RECIPIENTS, getSegmentLabel } from '../customers/segments/segment-model';
import { MarketingAudienceSummary } from './MarketingAudienceSummary';
import { MAILING_SEGMENTS, PROMO_FILTERS, marketingAudiences, type MarketingAudienceChoice, type MarketingSegmentChoice } from './mailing-model';
import type { MarketingEmailComposerState } from './useMarketingEmailComposer';
import { MailContentFields } from './editor/MailContentFields';
import { errorBlockIndex, mailErrorMessage } from './editor/mail-editor-model';
import { AccountChannelField, AccountRecipientPicker } from './AccountRecipientPicker';
import { AccountCardFields, AccountSendResultView, AttachmentsField } from './AccountCardFields';

const SEGMENT_CHOICES: MarketingSegmentChoice[] = ['all', ...MAILING_SEGMENTS];

/**
 * «Рекламная рассылка»: subscribers, a segment, picked addresses (broadcast, email only) or
 * clients with an account (email and/or the account, attachments). The audience decides the
 * mechanism; every recipient needs a marketing basis either way.
 */
export function MarketingEmailComposer({ state, canMarketingEmail, canNotify, locked }: {
    state: MarketingEmailComposerState
    canMarketingEmail: boolean
    canNotify: boolean
    /** Sending, or a draft that is no longer editable (sending, sent…): every field is read-only. */
    locked: boolean
}): React.ReactElement {
    const { l } = useAdminLocale();
    const s = state;
    const a = s.account;
    const audiences = marketingAudiences({ canMarketingEmail, canNotify });
    const segmentLabel = (segment: MarketingSegmentChoice) =>
        segment === 'all' ? l('Все клиенты', 'All customers', 'Visi klienti') : getSegmentLabel(segment, l);
    const audienceLabel = (choice: MarketingAudienceChoice): string => {
        if (choice === 'marketing_all') return l('Все доступные подписчики рекламных писем', 'All available promotional email subscribers', 'Visi pieejamie reklāmas e-pastu abonenti');
        if (choice === 'manual') return l('Выбрать вручную', 'Pick recipients by hand', 'Izvēlēties manuāli');
        if (choice === 'subscribers_no_account') return l('Подписчики без аккаунта', 'Subscribers without an account', 'Abonenti bez konta');
        if (choice === 'accounts') return l('Клиенты с аккаунтом: email и/или личный кабинет', 'Clients with an account: email and/or the personal account', 'Klienti ar kontu: e-pasts un/vai personīgais konts');
        return l('Сегмент клиентов', 'Customer segment', 'Klientu segments');
    };
    const summaryLabel = s.audience === null
        ? l('получатели не выбраны', 'no recipients chosen', 'saņēmēji nav izvēlēti')
        : s.audience === 'manual'
          ? l('Выбранные вручную получатели', 'Recipients picked by hand', 'Manuāli izvēlētie saņēmēji')
          : s.audience === 'segment' ? `${l('Сегмент', 'Segment', 'Segments')} «${segmentLabel(s.segment)}»` : audienceLabel(s.audience);
    const choiceHint = (choice: MarketingAudienceChoice): string => {
        if (choice === 'accounts') return l('— выбор клиентов, вложения, карточка в кабинете', '— pick clients, attachments, an account card', '— klientu izvēle, pielikumi, konta kartīte');
        if (choice === 'manual') {
            const available = s.summary?.audiences.marketing_all.eligible;
            return available === undefined ? '…' : l(`— выбрано ${s.manualSelected.size} из ${available}`, `— ${s.manualSelected.size} of ${available} picked`, `— izvēlēti ${s.manualSelected.size} no ${available}`);
        }
        const count = s.summary?.audiences[choice === 'segment' ? s.segment : choice];
        return count ? l(`— получат ${count.eligible} из ${count.candidates}`, `— ${count.eligible} of ${count.candidates} will get it`, `— saņems ${count.eligible} no ${count.candidates}`) : '…';
    };
    const manualListed = s.manualList?.recipients.length ?? 0;

    const shownError = s.sendError ?? null;
    const errorBlock = errorBlockIndex(shownError?.path);
    const letters = a.preview ? (a.preview.emailAddresses ?? a.preview.email) : 0;
    const accountHint = s.validation ?? (a.nothingDelivered ? { error: 'channel_empty' } : null);

    return (
        <div className="mailing-marketing space-y-5">
            {canMarketingEmail && <MarketingAudienceSummary summary={s.summary} />}

            <fieldset className="mailing-marketing__audience space-y-2">
                <legend className="mb-1 text-sm font-medium">{l('Получатели', 'Recipients', 'Saņēmēji')}</legend>
                {s.audience === null && (
                    <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                        {l(
                            'Выберите получателей. В копии рассылки и в рассылке из шаблона получатели не переносятся — их нужно выбрать заново.',
                            'Choose the recipients. A copy of a mailing and a mailing from a template carry no recipients — choose them again.',
                            'Izvēlieties saņēmējus. Izsūtnes kopijā un izsūtnē no veidnes saņēmēji netiek pārnesti — tie jāizvēlas no jauna.'
                        )}
                    </p>
                )}
                <RadioGroup value={s.audience ?? ''} disabled={locked} onValueChange={(v) => s.setAudience(v as MarketingAudienceChoice)} className="grid gap-2">
                    {audiences.map((choice) => (
                        <label key={choice} htmlFor={`mailing-audience-${choice}`} className="flex cursor-pointer items-start gap-2 text-sm">
                            <RadioGroupItem id={`mailing-audience-${choice}`} value={choice} className="mt-0.5" />
                            <span>
                                {audienceLabel(choice)}
                                <span className="ml-1 text-xs text-muted-foreground">{choiceHint(choice)}</span>
                            </span>
                        </label>
                    ))}
                </RadioGroup>
                {s.audience === 'segment' && (
                    <div className="max-w-xs pt-1">
                        <Select value={s.segment} disabled={locked} onValueChange={(v) => s.setSegment(v as MarketingSegmentChoice)}>
                            <SelectTrigger className="w-full" aria-label={l('Сегмент', 'Segment', 'Segments')}><SelectValue /></SelectTrigger>
                            <SelectContent>
                                {SEGMENT_CHOICES.map((segment) => (
                                    <SelectItem key={segment} value={segment}>{segmentLabel(segment)}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                )}
            </fieldset>

            {s.audience === 'manual' && (
                <div className="mailing-marketing__manual space-y-2 rounded-md border border-border p-3">
                    <p className="text-[11px] text-muted-foreground">
                        {l(
                            'Список — все адреса, которым разрешена рекламная рассылка: клиенты с согласием и подписчики newsletter, в том числе без аккаунта. Перед отправкой сервер ещё раз проверит каждый адрес.',
                            'The list holds every address that may receive marketing email: clients with consent and newsletter subscribers, including those without an account. The server checks every address again before sending.',
                            'Sarakstā ir visas adreses, kurām atļauts sūtīt reklāmas e-pastus: klienti ar piekrišanu un jaunumu abonenti, arī bez konta. Pirms nosūtīšanas serveris vēlreiz pārbauda katru adresi.'
                        )}
                    </p>
                    {s.manualError ? (
                        <p className="text-xs text-destructive">{l('Не удалось загрузить список получателей.', 'Could not load the recipient list.', 'Neizdevās ielādēt saņēmēju sarakstu.')}</p>
                    ) : !s.manualList ? (
                        <p className="text-xs text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>
                    ) : (
                        <>
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                <Button type="button" variant="outline" size="sm" disabled={locked || manualListed === 0 || s.manualSelected.size === manualListed} onClick={s.selectAllManual}>
                                    {l('Выбрать все', 'Select all', 'Atlasīt visus')}
                                </Button>
                                <Button type="button" variant="outline" size="sm" disabled={locked || s.manualSelected.size === 0} onClick={s.clearManual}>
                                    {l('Снять все', 'Clear all', 'Noņemt visus')}
                                </Button>
                                <span aria-live="polite" className={`rounded-full px-2.5 py-0.5 font-medium ${s.manualSelected.size > BROADCAST_MAX_RECIPIENTS ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' : 'bg-primary/10 text-primary'}`}>
                                    {l(
                                        `Выбрано: ${s.manualSelected.size} из ${manualListed} (максимум ${BROADCAST_MAX_RECIPIENTS})`,
                                        `Selected: ${s.manualSelected.size} of ${manualListed} (maximum ${BROADCAST_MAX_RECIPIENTS})`,
                                        `Atlasīti: ${s.manualSelected.size} no ${manualListed} (ne vairāk kā ${BROADCAST_MAX_RECIPIENTS})`
                                    )}
                                </span>
                            </div>
                            {s.manualList.truncated && (
                                <p className="text-xs text-amber-700 dark:text-amber-400">
                                    {l(`Показаны первые ${manualListed} из ${s.manualList.eligible} допустимых адресов.`, `Showing the first ${manualListed} of ${s.manualList.eligible} eligible addresses.`, `Parādītas pirmās ${manualListed} no ${s.manualList.eligible} atļautajām adresēm.`)}
                                </p>
                            )}
                            {manualListed === 0 ? (
                                <p className="text-xs text-muted-foreground">{l('Нет адресов, которым разрешена рекламная рассылка.', 'No address may receive marketing email.', 'Nav adrešu, kurām atļauts sūtīt reklāmas e-pastus.')}</p>
                            ) : (
                                <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border">
                                    {s.manualList.recipients.map((recipient) => {
                                        const name = `${recipient.firstName} ${recipient.lastName}`.trim();
                                        return (
                                            <label key={recipient.email} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50">
                                                <Checkbox checked={s.manualSelected.has(recipient.email)} disabled={locked} onCheckedChange={() => s.toggleManual(recipient.email)} />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate font-mono text-sm">{recipient.email}</span>
                                                    {name && <span className="block truncate text-xs text-muted-foreground">{name}</span>}
                                                </span>
                                                <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                                                    {recipient.hasAccount ? l('аккаунт', 'account', 'konts') : l('без аккаунта', 'no account', 'bez konta')}
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>
                            )}
                        </>
                    )}
                </div>
            )}

            {s.viaAccounts ? (
                <section aria-label={l('Клиенты с аккаунтом', 'Clients with an account', 'Klienti ar kontu')} className="mailing-marketing__accounts space-y-4 rounded-md border border-border p-3">
                    <AccountChannelField state={a} idPrefix="mailing-marketing" disabled={locked} hint={l(
                        'Реклама доставляется только по согласию: email — при согласии на рекламу или подтверждённой подписке и без отписки, в кабинете — при согласии в аккаунте. Выбор канала только сужает доставку.',
                        'Promotions are delivered only with consent: email needs marketing consent or a confirmed sign-up and no opt-out, the account needs the account’s own consent. The channel choice only narrows delivery.',
                        'Reklāma tiek piegādāta tikai ar piekrišanu: e-pastam vajadzīga piekrišana reklāmai vai apstiprināts abonements un nav atteikuma, kontam — piekrišana kontā. Kanāla izvēle tikai sašaurina piegādi.'
                    )} />
                    <AccountRecipientPicker state={a} filters={PROMO_FILTERS} idPrefix="mailing-marketing" disabled={locked} />
                </section>
            ) : s.audience === null ? null : (
                <p className="text-xs text-muted-foreground">
                    {l('Получатели:', 'Recipients:', 'Saņēmēji:')} <strong className="text-foreground">{s.countReady ? s.recipientCount : '…'}</strong>
                    {` · ${summaryLabel} · `}{l('канал: email, одно письмо на адрес', 'channel: email, one letter per address', 'kanāls: e-pasts, viena vēstule katrai adresei')}
                </p>
            )}

            {!s.viaAccounts || a.sendsEmail ? (
                <MailContentFields draft={s.draft} idPrefix="mailing-marketing" disabled={locked} errorBlock={errorBlock}
                    accent={s.viaAccounts ? NOTIFICATION_ACCENT.promo : undefined} unsubscribe />
            ) : (
                <p className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                    {l('Выбран канал «Только личный кабинет»: письмо не отправляется.', 'The channel is «Account only»: no letter is sent.', 'Izvēlēts kanāls «Tikai konts»: vēstule netiek sūtīta.')}
                </p>
            )}
            {s.viaAccounts && a.createsCard && <AccountCardFields state={a} draft={s.draft} idPrefix="mailing-marketing" disabled={locked} />}
            {s.viaAccounts && <AttachmentsField state={a} disabled={locked} />}

            <div className="flex flex-wrap items-center gap-3">
                <ConfirmActionDialog
                    title={l('Подтвердите рассылку', 'Confirm the mailing', 'Apstipriniet izsūtni')}
                    description={s.viaAccounts ? l(
                        `Рекламная рассылка клиентам с аккаунтом: писем ${letters}, карточек в кабинете ${a.preview?.app ?? 0}${a.attachments.length ? `, вложений ${a.attachments.length}` : ''}. Получат только клиенты с согласием на рекламу и без отписки, не больше одного письма на адрес. Это действие нельзя отменить.`,
                        `Marketing mailing to clients with an account: ${letters} letters, ${a.preview?.app ?? 0} account cards${a.attachments.length ? `, ${a.attachments.length} attachments` : ''}. Only clients with marketing consent and no opt-out receive it, at most one letter per address. This cannot be undone.`,
                        `Reklāmas izsūtne klientiem ar kontu: ${letters} vēstules, ${a.preview?.app ?? 0} konta kartītes${a.attachments.length ? `, ${a.attachments.length} pielikumi` : ''}. To saņems tikai klienti ar piekrišanu reklāmai un bez atteikuma, ne vairāk kā viena vēstule katrai adresei. Šo darbību nevar atsaukt.`
                    ) : l(
                        `Рекламное письмо по email: ${summaryLabel} (${s.recipientCount}). Получат только адреса с согласием на рекламу или подтверждённой подпиской и без отписки, по одному письму на адрес. Это действие нельзя отменить.`,
                        `Marketing email: ${summaryLabel} (${s.recipientCount}). Only addresses with marketing consent or a confirmed sign-up and no opt-out receive it, one email per address. This cannot be undone.`,
                        `Reklāmas e-pasts: ${summaryLabel} (${s.recipientCount}). To saņems tikai adreses ar piekrišanu reklāmai vai apstiprinātu abonementu un bez atteikuma, viena vēstule katrai adresei. Šo darbību nevar atsaukt.`
                    )}
                    confirmLabel={l('Отправить', 'Send', 'Nosūtīt')}
                    cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                    onConfirm={() => void s.send()}
                    trigger={
                        <Button disabled={!s.canSend || locked}>
                            {s.busy
                                ? l('Отправка…', 'Sending…', 'Sūta…')
                                : s.viaAccounts
                                  ? l(`Отправить: писем ${letters}, в кабинет ${a.preview?.app ?? 0}`, `Send: ${letters} letters, ${a.preview?.app ?? 0} cards`, `Nosūtīt: ${letters} vēstules, ${a.preview?.app ?? 0} kartītes`)
                                  : l(`Отправить: ${s.recipientCount}`, `Send to ${s.recipientCount}`, `Nosūtīt: ${s.recipientCount}`)}
                        </Button>
                    }
                />
                {!shownError && (s.viaAccounts ? accountHint : s.validation) && (
                    <span className="text-xs text-muted-foreground">{mailErrorMessage((s.viaAccounts ? accountHint : s.validation)!, l)}</span>
                )}
                {!s.viaAccounts && s.recipientCount > BROADCAST_MAX_RECIPIENTS && (
                    <span className="text-xs text-amber-700 dark:text-amber-400">
                        {s.audience === 'manual'
                            ? l(`В одной рассылке допустимо не более ${BROADCAST_MAX_RECIPIENTS} получателей. Снимите часть отметок.`, `A broadcast can have at most ${BROADCAST_MAX_RECIPIENTS} recipients. Unpick some addresses.`, `Vienā izsūtnē drīkst būt ne vairāk kā ${BROADCAST_MAX_RECIPIENTS} saņēmēju. Noņemiet daļu atzīmju.`)
                            : l(`В одной рассылке допустимо не более ${BROADCAST_MAX_RECIPIENTS} получателей. Выберите более узкую аудиторию.`, `A broadcast can have at most ${BROADCAST_MAX_RECIPIENTS} recipients. Select a narrower audience.`, `Vienā izsūtnē drīkst būt ne vairāk kā ${BROADCAST_MAX_RECIPIENTS} saņēmēju. Izvēlieties šaurāku auditoriju.`)}
                    </span>
                )}
            </div>

            {shownError && (
                <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
                    {mailErrorMessage(shownError, l)}
                </div>
            )}

            {s.viaAccounts && <AccountSendResultView state={a} />}
            {!s.viaAccounts && s.result && (
                <div role="status" className={`rounded-lg border px-4 py-3 ${s.result.failed === 0 ? 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20' : 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20'}`}>
                    <p className="text-sm font-medium">
                        {l('Рассылка завершена:', 'Broadcast completed:', 'Izsūtne pabeigta:')}{' '}
                        <span className="text-green-700 dark:text-green-400">{s.result.sent} {l('принято SMTP', 'accepted by SMTP', 'SMTP pieņēma')}</span>
                        {!!s.result.unknown && <span> · {s.result.unknown} {l('с неизвестным исходом SMTP', 'with unknown SMTP outcome', 'ar nezināmu SMTP iznākumu')}</span>}
                        {s.result.failed > (s.result.unknown ?? 0) && <span className="text-red-600 dark:text-red-400"> · {s.result.failed - (s.result.unknown ?? 0)} {l('не принято SMTP', 'not accepted by SMTP', 'SMTP nepieņēma')}</span>}
                    </p>
                    {((s.result.noConsent ?? 0) + (s.result.optedOut ?? 0)) > 0 && (
                        <p className="mt-1 text-xs text-muted-foreground">
                            {l(`Пропущено: нет согласия на рекламу — ${s.result.noConsent ?? 0}; отписаны — ${s.result.optedOut ?? 0}`, `Skipped: no marketing consent — ${s.result.noConsent ?? 0}; unsubscribed — ${s.result.optedOut ?? 0}`, `Izlaisti: nav piekrišanas reklāmai — ${s.result.noConsent ?? 0}; atteikušies — ${s.result.optedOut ?? 0}`)}
                        </p>
                    )}
                    {(s.result.notEligible ?? 0) > 0 && (
                        <p className="mt-1 text-xs text-muted-foreground">
                            {l(`Не отправлено выбранным адресам, которые уже недоступны для рассылки: ${s.result.notEligible}`, `Not sent to picked addresses that may no longer receive it: ${s.result.notEligible}`, `Nav nosūtīts atlasītajām adresēm, kuras vairs nav pieejamas izsūtnei: ${s.result.notEligible}`)}
                        </p>
                    )}
                </div>
            )}
        </div>
    );
}
