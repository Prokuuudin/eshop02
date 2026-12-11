'use client';

import { useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { BROADCAST_BANNER_ACCEPT, BROADCAST_BANNER_ALT_MAX_LENGTH, BROADCAST_BANNER_URL_MAX_LENGTH } from '@/lib/broadcast-banner';
import { renderBroadcastEmail, renderVars } from '@/lib/mailings/render-email';
import { BROADCAST_MAX_RECIPIENTS, getSegmentLabel } from '../customers/segments/segment-model';
import { MarketingAudienceSummary } from '../customers/segments/MarketingAudienceSummary';
import { EmailPreview } from './EmailPreview';
import { MAILING_SEGMENTS, type MarketingAudienceChoice, type MarketingSegmentChoice } from './mailing-model';
import type { MarketingEmailComposerState } from './useMarketingEmailComposer';

const AUDIENCE_CHOICES: MarketingAudienceChoice[] = ['marketing_all', 'manual', 'subscribers_no_account', 'segment'];
const SEGMENT_CHOICES: MarketingSegmentChoice[] = ['all', ...MAILING_SEGMENTS];

/** «Рекламное письмо»: marketing email to subscribers, a segment or picked addresses (/api/admin/broadcast). */
export function MarketingEmailComposer({ state }: { state: MarketingEmailComposerState }): React.ReactElement {
    const { l, locale } = useAdminLocale();
    const s = state;
    const bannerInput = useRef<HTMLInputElement>(null);
    const sampleVars = { first_name: l('Иван', 'John', 'Jānis'), last_name: l('Петров', 'Smith', 'Bērziņš'), email: 'customer@example.com' };

    const segmentLabel = (segment: MarketingSegmentChoice) =>
        segment === 'all' ? l('Все клиенты', 'All customers', 'Visi klienti') : getSegmentLabel(segment, l);
    const audienceLabel = (choice: MarketingAudienceChoice): string => {
        if (choice === 'marketing_all') return l('Все доступные подписчики рекламных писем', 'All available promotional email subscribers', 'Visi pieejamie reklāmas e-pastu abonenti');
        if (choice === 'manual') return l('Выбрать вручную', 'Pick recipients by hand', 'Izvēlēties manuāli');
        if (choice === 'subscribers_no_account') return l('Подписчики без аккаунта', 'Subscribers without an account', 'Abonenti bez konta');
        return l('Сегмент клиентов', 'Customer segment', 'Klientu segments');
    };
    const summaryLabel = s.audience === 'manual'
        ? l('Выбранные вручную получатели', 'Recipients picked by hand', 'Manuāli izvēlētie saņēmēji')
        : s.audience === 'segment' ? `${l('Сегмент', 'Segment', 'Segments')} «${segmentLabel(s.segment)}»` : audienceLabel(s.audience);
    const choiceHint = (choice: MarketingAudienceChoice): string => {
        if (choice === 'manual') {
            const available = s.summary?.audiences.marketing_all.eligible;
            return available === undefined ? '…' : l(`— выбрано ${s.manualSelected.size} из ${available}`, `— ${s.manualSelected.size} of ${available} picked`, `— izvēlēti ${s.manualSelected.size} no ${available}`);
        }
        const count = s.summary?.audiences[choice === 'segment' ? s.segment : choice];
        return count ? l(`— получат ${count.eligible} из ${count.candidates}`, `— ${count.eligible} of ${count.candidates} will get it`, `— saņems ${count.eligible} no ${count.candidates}`) : '…';
    };
    const manualListed = s.manualList?.recipients.length ?? 0;

    const previewHtml = s.body.trim() || s.banner
        ? renderBroadcastEmail({
              body: renderVars(s.body, sampleVars),
              banner: s.banner ? { src: `/api/media/${s.banner.name}`, alt: s.banner.alt, link: s.bannerLink || '' } : null,
              unsubUrl: '#',
          }).html
        : null;

    return (
        <div className="mailing-marketing space-y-5">
            <MarketingAudienceSummary summary={s.summary} />

            <fieldset className="mailing-marketing__audience space-y-2">
                <legend className="mb-1 text-sm font-medium">{l('Получатели', 'Recipients', 'Saņēmēji')}</legend>
                <RadioGroup value={s.audience} onValueChange={(v) => s.setAudience(v as MarketingAudienceChoice)} className="grid gap-2">
                    {AUDIENCE_CHOICES.map((choice) => (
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
                        <Select value={s.segment} onValueChange={(v) => s.setSegment(v as MarketingSegmentChoice)}>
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
                                <Button type="button" variant="outline" size="sm" disabled={manualListed === 0 || s.manualSelected.size === manualListed} onClick={s.selectAllManual}>
                                    {l('Выбрать все', 'Select all', 'Atlasīt visus')}
                                </Button>
                                <Button type="button" variant="outline" size="sm" disabled={s.manualSelected.size === 0} onClick={s.clearManual}>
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
                                                <Checkbox checked={s.manualSelected.has(recipient.email)} onCheckedChange={() => s.toggleManual(recipient.email)} />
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

            <p className="text-xs text-muted-foreground">
                {l('Получатели:', 'Recipients:', 'Saņēmēji:')} <strong className="text-foreground">{s.countReady ? s.recipientCount : '…'}</strong>
                {` · ${summaryLabel} · `}{l('канал: email', 'channel: email', 'kanāls: e-pasts')}
                {' · '}{l('Переменные:', 'Variables:', 'Mainīgie:')}{' '}
                <code className="rounded bg-muted px-1">{'{first_name}'}</code>{' '}
                <code className="rounded bg-muted px-1">{'{last_name}'}</code>{' '}
                <code className="rounded bg-muted px-1">{'{email}'}</code>
            </p>

            <div>
                <label htmlFor="mailing-subject" className="mb-1 block text-sm font-medium">{l('Тема письма', 'Email subject', 'E-pasta tēma')}</label>
                <Input id="mailing-subject" value={s.subject} onChange={(e) => s.setSubject(e.target.value)}
                    placeholder={l('Например: Привет, {first_name}! Специальное предложение для вас', 'For example: Hi, {first_name}! A special offer for you', 'Piemēram: Sveiki, {first_name}! Īpašs piedāvājums jums')} />
            </div>
            <div>
                <label htmlFor="mailing-body" className="mb-1 block text-sm font-medium">{l('Текст письма', 'Email body', 'E-pasta teksts')}</label>
                <Textarea id="mailing-body" rows={7} value={s.body} onChange={(e) => s.setBody(e.target.value)} className="w-full resize-y text-sm"
                    placeholder={l('Здравствуйте, {first_name}!\n\nПишем вам по поводу...', 'Hello, {first_name}!\n\nWe are writing to you about...', 'Sveiki, {first_name}!\n\nRakstām jums par...')} />
            </div>

            <fieldset className="mailing-marketing__banner space-y-3 rounded-md border border-border p-3" disabled={s.sending}>
                <legend className="px-1 text-sm font-medium">{l('Рекламный баннер (необязательно)', 'Promotional banner (optional)', 'Reklāmas baneris (pēc izvēles)')}</legend>
                <p className="text-xs text-muted-foreground">{l('JPEG или PNG, до 1 МБ', 'JPEG or PNG, up to 1 MB', 'JPEG vai PNG, līdz 1 MB')}</p>
                <input ref={bannerInput} type="file" accept={BROADCAST_BANNER_ACCEPT} hidden
                    onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = '';
                        if (file) void s.uploadBanner(file);
                    }} />
                <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={s.bannerUploading} onClick={() => bannerInput.current?.click()}>
                        {s.bannerUploading ? l('Загрузка…', 'Uploading…', 'Augšupielādē…') : s.banner ? l('Заменить', 'Replace', 'Aizstāt') : l('Загрузить изображение', 'Upload image', 'Augšupielādēt attēlu')}
                    </Button>
                    {s.banner && (
                        <Button type="button" size="sm" variant="outline" disabled={s.bannerUploading} onClick={s.removeBanner}>{l('Удалить', 'Remove', 'Noņemt')}</Button>
                    )}
                    <Button type="button" size="sm" variant="outline" disabled={s.bannerUploading || s.library?.status === 'loading'}
                        aria-expanded={s.library !== null} aria-controls="mailing-banner-library" onClick={s.toggleLibrary}>
                        {s.library ? l('Закрыть список', 'Close list', 'Aizvērt sarakstu') : l('Выбрать загруженный баннер', 'Choose an uploaded banner', 'Izvēlēties augšupielādētu baneri')}
                    </Button>
                </div>
                {s.library && (
                    <div id="mailing-banner-library" className="max-h-60 overflow-y-auto" aria-busy={s.library.status === 'loading'}>
                        {s.library.status === 'loading' && <p role="status" className="text-sm">{l('Загружаем баннеры…', 'Loading banners…', 'Ielādē banerus…')}</p>}
                        {s.library.status === 'error' && <p role="alert" className="text-sm text-destructive">{l('Не удалось загрузить список баннеров.', 'Could not load the banner list.', 'Neizdevās ielādēt baneru sarakstu.')}</p>}
                        {s.library.status === 'ready' && (s.library.files.length ? (
                            <div className="grid grid-cols-2 gap-2 p-1 sm:grid-cols-3">
                                {s.library.files.map(({ name, createdAt }) => {
                                    const date = new Date(createdAt).toLocaleString(locale);
                                    return (
                                        <Button key={name} type="button" variant="outline" disabled={s.bannerUploading} className="h-auto min-w-0 flex-col whitespace-normal p-2 text-xs"
                                            aria-label={`${l('Выбрать баннер', 'Select banner', 'Izvēlēties baneri')} · ${date}`}
                                            onClick={() => { s.selectBanner(name); s.toggleLibrary(); }}>
                                            {/* eslint-disable-next-line @next/next/no-img-element -- the original media, as in the email */}
                                            <img src={`/api/media/${name}`} alt="" loading="lazy" className="h-16 w-full object-contain" />
                                            <span>{date}</span>
                                        </Button>
                                    );
                                })}
                            </div>
                        ) : (
                            <p className="text-sm text-muted-foreground">{l('Загруженных баннеров пока нет.', 'No banners have been uploaded yet.', 'Vēl nav augšupielādētu baneru.')}</p>
                        ))}
                    </div>
                )}
                {s.bannerError && (
                    <p role="alert" className="text-sm text-destructive">
                        {s.bannerError === 'size'
                            ? l('Размер файла превышает 1 МБ.', 'The file exceeds 1 MB.', 'Faila lielums pārsniedz 1 MB.')
                            : s.bannerError === 'format'
                              ? l('Выберите корректный файл JPEG или PNG.', 'Choose a valid JPEG or PNG file.', 'Izvēlieties derīgu JPEG vai PNG failu.')
                              : l('Загрузка не удалась. Попробуйте ещё раз.', 'Upload failed. Try again.', 'Augšupielāde neizdevās. Mēģiniet vēlreiz.')}
                    </p>
                )}
                {s.banner && (
                    <>
                        {/* eslint-disable-next-line @next/next/no-img-element -- the original media, as in the email */}
                        <img src={`/api/media/${s.banner.name}`} alt={s.banner.alt} className="block h-auto w-full max-w-40" />
                        <label className="block space-y-1 text-sm">
                            <span>{l('Описание изображения (обязательно)', 'Image description (required)', 'Attēla apraksts (obligāts)')}</span>
                            <Input required maxLength={BROADCAST_BANNER_ALT_MAX_LENGTH} value={s.banner.alt} onChange={(e) => s.setBanner({ ...s.banner!, alt: e.target.value })} />
                        </label>
                        <label className="block space-y-1 text-sm">
                            <span>{l('HTTPS-ссылка (необязательно)', 'HTTPS link (optional)', 'HTTPS saite (pēc izvēles)')}</span>
                            <Input type="url" maxLength={BROADCAST_BANNER_URL_MAX_LENGTH} value={s.banner.link} aria-invalid={s.bannerLink === null}
                                onChange={(e) => s.setBanner({ ...s.banner!, link: e.target.value })} />
                            {s.bannerLink === null && (
                                <span className="block text-xs text-destructive">{l('Введите полный адрес, начинающийся с https://.', 'Enter a full URL starting with https://.', 'Ievadiet pilnu adresi, kas sākas ar https://.')}</span>
                            )}
                        </label>
                    </>
                )}
            </fieldset>

            <section aria-label={l('Предпросмотр', 'Preview', 'Priekšskatījums')} className="space-y-1">
                <p className="text-sm font-medium">{l('Предпросмотр', 'Preview', 'Priekšskatījums')}</p>
                <EmailPreview subject={renderVars(s.subject, sampleVars)} html={previewHtml} />
            </section>

            <div className="flex flex-wrap items-center gap-3">
                <ConfirmActionDialog
                    title={l('Подтвердите рассылку', 'Confirm broadcast', 'Apstipriniet izsūtni')}
                    description={l(
                        `Рекламное письмо по email: ${summaryLabel} (${s.recipientCount})${s.banner ? ', с баннером' : ''}. Получат только адреса с согласием на рекламу или подтверждённой подпиской и без отписки, по одному письму на адрес. Это действие нельзя отменить.`,
                        `Marketing email: ${summaryLabel} (${s.recipientCount})${s.banner ? ', with a banner' : ''}. Only addresses with marketing consent or a confirmed sign-up and no opt-out receive it, one email per address. This cannot be undone.`,
                        `Reklāmas e-pasts: ${summaryLabel} (${s.recipientCount})${s.banner ? ', ar baneri' : ''}. To saņems tikai adreses ar piekrišanu reklāmai vai apstiprinātu abonementu un bez atteikuma, viena vēstule katrai adresei. Šo darbību nevar atsaukt.`
                    )}
                    confirmLabel={l('Отправить', 'Send', 'Nosūtīt')}
                    cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                    onConfirm={() => void s.send()}
                    trigger={
                        <Button disabled={!s.canSend}>
                            {s.sending
                                ? l(`Отправка (${s.recipientCount} писем)...`, `Sending (${s.recipientCount} emails)...`, `Sūta (${s.recipientCount} e-pasti)...`)
                                : l(`Отправить: ${s.recipientCount}`, `Send to ${s.recipientCount}`, `Nosūtīt: ${s.recipientCount}`)}
                        </Button>
                    }
                />
                {(!s.subject.trim() || !s.body.trim()) && (
                    <span className="text-xs text-muted-foreground">{l('Заполните тему и текст', 'Enter a subject and message', 'Ievadiet tēmu un tekstu')}</span>
                )}
                {s.banner && (!s.banner.alt.trim() || s.bannerLink === null) && (
                    <span className="text-xs text-destructive">{l('Проверьте описание и ссылку баннера.', 'Check the banner description and link.', 'Pārbaudiet banera aprakstu un saiti.')}</span>
                )}
                {s.recipientCount > BROADCAST_MAX_RECIPIENTS && (
                    <span className="text-xs text-amber-700 dark:text-amber-400">
                        {s.audience === 'manual'
                            ? l(`В одной рассылке допустимо не более ${BROADCAST_MAX_RECIPIENTS} получателей. Снимите часть отметок.`, `A broadcast can have at most ${BROADCAST_MAX_RECIPIENTS} recipients. Unpick some addresses.`, `Vienā izsūtnē drīkst būt ne vairāk kā ${BROADCAST_MAX_RECIPIENTS} saņēmēju. Noņemiet daļu atzīmju.`)
                            : l(`В одной рассылке допустимо не более ${BROADCAST_MAX_RECIPIENTS} получателей. Выберите более узкую аудиторию.`, `A broadcast can have at most ${BROADCAST_MAX_RECIPIENTS} recipients. Select a narrower audience.`, `Vienā izsūtnē drīkst būt ne vairāk kā ${BROADCAST_MAX_RECIPIENTS} saņēmēju. Izvēlieties šaurāku auditoriju.`)}
                    </span>
                )}
            </div>

            {s.result && (
                <div role="status" className={`rounded-lg border px-4 py-3 ${s.result.failed === 0 ? 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20' : 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20'}`}>
                    <p className="text-sm font-medium">
                        {l('Рассылка завершена:', 'Broadcast completed:', 'Izsūtne pabeigta:')}{' '}
                        <span className="text-green-700 dark:text-green-400">{s.result.sent} {l('отправлено', 'sent', 'nosūtīti')}</span>
                        {s.result.failed > 0 && <span className="text-red-600 dark:text-red-400"> · {s.result.failed} {l('ошибок', 'failed', 'kļūdas')}</span>}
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
                    {s.result.failedEmails.length > 0 && (
                        <p className="mt-1 text-xs text-muted-foreground">{l('Не доставлено:', 'Not delivered:', 'Nav piegādāts:')} {s.result.failedEmails.join(', ')}</p>
                    )}
                </div>
            )}
        </div>
    );
}
