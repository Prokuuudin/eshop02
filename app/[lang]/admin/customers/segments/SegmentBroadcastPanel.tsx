'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import {
    BROADCAST_BANNER_ACCEPT, BROADCAST_BANNER_ALT_MAX_LENGTH, BROADCAST_BANNER_URL_MAX_LENGTH, isBroadcastBannerName,
} from '@/lib/broadcast-banner';
import { BROADCAST_MAX_RECIPIENTS, renderPreview, type BroadcastAudienceChoice } from './segment-model';
import { MarketingAudienceSummary } from './MarketingAudienceSummary';
import type { useCustomerSegmentsPage } from './useCustomerSegmentsPage';

type SegmentsState = ReturnType<typeof useCustomerSegmentsPage>;
type BannerLibrary = { status: 'loading' | 'error' } | { status: 'ready'; files: { name: string; createdAt: string }[] };

export function SegmentBroadcastPanel({ state }: { state: SegmentsState }): React.ReactElement | null {
    const {
        l, locale, segmentLabel, sampleVars, unsubscribeText, counts, activeTab, showBroadcast,
        setShowBroadcast, bSubject, setBSubject, bBody, setBBody, bTab, setBTab, bResult,
        setBResult, broadcastRecipientCount, sendBroadcast, sendButtonLabel, canSend,
        bAudience, setBAudience, audienceSummary, broadcastCountReady,
        manualList, manualError, manualSelected, toggleManual, selectAllManual, clearManual,
        bBanner, setBBanner, bannerUploading, bannerError, bannerLink, uploadBanner, selectBanner, removeBanner,
        mobilePreview, setMobilePreview, bSending,
    } = state;
    const bannerInput = useRef<HTMLInputElement>(null);
    const [library, setLibrary] = useState<BannerLibrary | null>(null);
    const toggleBannerLibrary = async () => {
        if (library) {
            setLibrary(null);
            return;
        }
        setLibrary({ status: 'loading' });
        try {
            const response = await fetch('/api/admin/media?purpose=broadcast-banner');
            if (!response.ok) throw new Error('Banner list unavailable');
            const { files } = await response.json() as { files: { name: string; createdAt: string }[] };
            setLibrary({ status: 'ready', files: files.filter(({ name }) => isBroadcastBannerName(name)) });
        } catch {
            setLibrary({ status: 'error' });
        }
    };
    const bannerPreview = bBanner && (
        // The email also uses the original media URL and the image's intrinsic aspect ratio.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/media/${bBanner.name}`} alt={bBanner.alt} className="block h-auto w-full max-w-[552px]" />
    );

    const audienceLabel = (choice: BroadcastAudienceChoice): string => {
        if (choice === 'marketing_all') {
            return l('Все доступные подписчики рекламных писем', 'All available promotional email subscribers', 'Visi pieejamie reklāmas e-pastu abonenti');
        }
        if (choice === 'manual') {
            return l('Выбрать вручную', 'Pick recipients by hand', 'Izvēlēties manuāli');
        }
        if (choice === 'subscribers_no_account') {
            return l('Подписчики без аккаунта', 'Subscribers without an account', 'Abonenti bez konta');
        }
        return activeTab === 'all'
            ? l('Сегмент «Все клиенты»', 'Segment “All customers”', 'Segments “Visi klienti”')
            : `${l('Сегмент', 'Segment', 'Segments')} «${segmentLabel(activeTab)}»`;
    };
    /** The chosen audience as a summary (header, counter, confirmation). */
    const audienceSummaryLabel = (choice: BroadcastAudienceChoice): string =>
        choice === 'manual'
            ? l('Выбранные вручную получатели', 'Recipients picked by hand', 'Manuāli izvēlētie saņēmēji')
            : audienceLabel(choice);

    const audienceChoices: BroadcastAudienceChoice[] = ['marketing_all', 'manual', 'subscribers_no_account', 'segment'];
    const choiceCount = (choice: BroadcastAudienceChoice) =>
        choice === 'manual' ? null : (audienceSummary?.audiences[choice === 'segment' ? activeTab : choice] ?? null);
    const choiceHint = (choice: BroadcastAudienceChoice): string => {
        if (choice === 'manual') {
            const available = audienceSummary?.audiences.marketing_all.eligible;
            return available === undefined
                ? '…'
                : l(
                      `— выбрано ${manualSelected.size} из ${available}`,
                      `— ${manualSelected.size} of ${available} picked`,
                      `— izvēlēti ${manualSelected.size} no ${available}`
                  );
        }
        const count = choiceCount(choice);
        return count
            ? l(
                  `— получат ${count.eligible} из ${count.candidates}`,
                  `— ${count.eligible} of ${count.candidates} will get it`,
                  `— saņems ${count.eligible} no ${count.candidates}`
              )
            : '…';
    };
    const manualListed = manualList?.recipients.length ?? 0;
    const allManualSelected = manualListed > 0 && manualSelected.size === manualListed;

    if (!Object.values(counts).some(Boolean)) return null;

    return (
        <>
{/* Broadcast panel */}
                        
                            <div className="rounded-xl border border-primary/30 dark:border-primary/40 bg-card">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setShowBroadcast((v) => !v);
                                        setBResult(null);
                                    }}
                                    className="w-full flex items-center justify-between px-5 py-3.5 text-left"
                                >
                                    <div className="flex items-center gap-3">
                                        <span className="text-sm font-semibold text-primary dark:text-primary">
                                            {l(
                                                'Рассылка по сегменту',
                                                'Segment broadcast',
                                                'Segmenta izsūtne'
                                            )}
                                        </span>
                                        <span className="rounded-full bg-primary/10 dark:bg-primary/40 px-2.5 py-0.5 text-xs font-medium text-primary dark:text-primary">
                                            {broadcastCountReady ? broadcastRecipientCount : '…'}{' '}
                                            {l('получателей', 'recipients', 'saņēmēji')}
                                            {` · ${audienceSummaryLabel(bAudience)}`}
                                        </span>
                                    </div>
                                    <span className="text-muted-foreground text-xs">
                                        {showBroadcast
                                            ? `▲ ${l('Свернуть', 'Collapse', 'Sakļaut')}`
                                            : `▼ ${l('Развернуть', 'Expand', 'Izvērst')}`}
                                    </span>
                                </button>

                                {showBroadcast && (
                                    <div className="border-t border-primary/10 dark:border-primary/40 px-5 py-4 space-y-4">
                                        <MarketingAudienceSummary summary={audienceSummary} />
                                        {/* Audience */}
                                        <fieldset className="broadcast-audience space-y-2">
                                            <legend className="mb-1 text-xs font-medium text-muted-foreground">
                                                {l('Кому отправить', 'Send to', 'Kam sūtīt')}
                                            </legend>
                                            <RadioGroup
                                                value={bAudience}
                                                onValueChange={(value) => setBAudience(value as BroadcastAudienceChoice)}
                                                className="grid gap-2"
                                            >
                                                {audienceChoices.map((choice) => {
                                                    return (
                                                        <label
                                                            key={choice}
                                                            htmlFor={`broadcast-audience-${choice}`}
                                                            className="broadcast-audience__option flex cursor-pointer items-start gap-2 text-sm"
                                                        >
                                                            <RadioGroupItem id={`broadcast-audience-${choice}`} value={choice} className="mt-0.5" />
                                                            <span>
                                                                {audienceLabel(choice)}
                                                                <span className="ml-1 text-xs text-muted-foreground">
                                                                    {choiceHint(choice)}
                                                                </span>
                                                            </span>
                                                        </label>
                                                    );
                                                })}
                                            </RadioGroup>
                                            {bAudience === 'segment' && (
                                                <p className="text-[11px] text-muted-foreground">
                                                    {l(
                                                        'Сегмент выбирается вкладкой выше.',
                                                        'The segment is the tab selected above.',
                                                        'Segmentu izvēlas ar cilni augstāk.'
                                                    )}
                                                </p>
                                            )}
                                        </fieldset>
                                        {bAudience === 'manual' && (
                                            <div className="broadcast-manual space-y-2 rounded-md border border-border p-3">
                                                <p className="broadcast-manual__hint text-[11px] text-muted-foreground">
                                                    {l(
                                                        'Список — все адреса, которым разрешена рекламная рассылка: клиенты с согласием и подписчики newsletter, в том числе без аккаунта. Перед отправкой сервер ещё раз проверит каждый адрес.',
                                                        'The list holds every address that may receive marketing email: clients with consent and newsletter subscribers, including those without an account. The server checks every address again before sending.',
                                                        'Sarakstā ir visas adreses, kurām atļauts sūtīt reklāmas e-pastus: klienti ar piekrišanu un jaunumu abonenti, arī bez konta. Pirms nosūtīšanas serveris vēlreiz pārbauda katru adresi.'
                                                    )}
                                                </p>
                                                {manualError ? (
                                                    <p className="broadcast-manual__error text-xs text-red-700 dark:text-red-300">
                                                        {l(
                                                            'Не удалось загрузить список получателей.',
                                                            'Could not load the recipient list.',
                                                            'Neizdevās ielādēt saņēmēju sarakstu.'
                                                        )}
                                                    </p>
                                                ) : !manualList ? (
                                                    <p className="text-xs text-muted-foreground">
                                                        {l('Загрузка…', 'Loading…', 'Ielādē…')}
                                                    </p>
                                                ) : (
                                                    <>
                                                        <div className="broadcast-manual__toolbar flex flex-wrap items-center gap-2 text-xs">
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                size="sm"
                                                                disabled={manualListed === 0 || allManualSelected}
                                                                onClick={selectAllManual}
                                                            >
                                                                {l('Выбрать все', 'Select all', 'Atlasīt visus')}
                                                            </Button>
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                size="sm"
                                                                disabled={manualSelected.size === 0}
                                                                onClick={clearManual}
                                                            >
                                                                {l('Снять все', 'Clear all', 'Noņemt visus')}
                                                            </Button>
                                                            <span
                                                                className={`broadcast-manual__counter rounded-full px-2.5 py-0.5 font-medium ${
                                                                    manualSelected.size > BROADCAST_MAX_RECIPIENTS
                                                                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                                                                        : 'bg-primary/10 text-primary'
                                                                }`}
                                                                aria-live="polite"
                                                            >
                                                                {l(
                                                                    `Выбрано: ${manualSelected.size} из ${manualListed} (максимум ${BROADCAST_MAX_RECIPIENTS})`,
                                                                    `Selected: ${manualSelected.size} of ${manualListed} (maximum ${BROADCAST_MAX_RECIPIENTS})`,
                                                                    `Atlasīti: ${manualSelected.size} no ${manualListed} (ne vairāk kā ${BROADCAST_MAX_RECIPIENTS})`
                                                                )}
                                                            </span>
                                                        </div>
                                                        {manualList.truncated && (
                                                            <p className="broadcast-manual__truncated text-xs text-amber-700 dark:text-amber-400">
                                                                {l(
                                                                    `Показаны первые ${manualListed} из ${manualList.eligible} допустимых адресов.`,
                                                                    `Showing the first ${manualListed} of ${manualList.eligible} eligible addresses.`,
                                                                    `Parādītas pirmās ${manualListed} no ${manualList.eligible} atļautajām adresēm.`
                                                                )}
                                                            </p>
                                                        )}
                                                        {manualListed === 0 ? (
                                                            <p className="text-xs text-muted-foreground">
                                                                {l(
                                                                    'Нет адресов, которым разрешена рекламная рассылка.',
                                                                    'No address may receive marketing email.',
                                                                    'Nav adrešu, kurām atļauts sūtīt reklāmas e-pastus.'
                                                                )}
                                                            </p>
                                                        ) : (
                                                            <div className="broadcast-manual__list max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border">
                                                                {manualList.recipients.map((recipient) => {
                                                                    const name = `${recipient.firstName} ${recipient.lastName}`.trim();
                                                                    return (
                                                                        <label
                                                                            key={recipient.email}
                                                                            className="broadcast-manual__item flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50"
                                                                        >
                                                                            <Checkbox
                                                                                checked={manualSelected.has(recipient.email)}
                                                                                onCheckedChange={() => toggleManual(recipient.email)}
                                                                            />
                                                                            <span className="min-w-0 flex-1">
                                                                                <span className="block truncate font-mono text-sm">{recipient.email}</span>
                                                                                {name && (
                                                                                    <span className="block truncate text-xs text-muted-foreground">{name}</span>
                                                                                )}
                                                                            </span>
                                                                            <span className="broadcast-manual__kind shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                                                                                {recipient.hasAccount
                                                                                    ? l('аккаунт', 'account', 'konts')
                                                                                    : l('без аккаунта', 'no account', 'bez konta')}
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
                                        {/* Recipients info */}
                                        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                                            <span>
                                                {l('Получатели:', 'Recipients:', 'Saņēmēji:')}{' '}
                                                <strong className="text-foreground">
                                                    {broadcastCountReady ? broadcastRecipientCount : '…'}
                                                </strong>
                                                {` · ${audienceSummaryLabel(bAudience)}`}
                                            </span>
                                            <span className="text-muted-foreground">·</span>
                                            <span>
                                                {l('Переменные:', 'Variables:', 'Mainīgie:')}{' '}
                                                <code className="bg-muted px-1 rounded">
                                                    {'{first_name}'}
                                                </code>{' '}
                                                <code className="bg-muted px-1 rounded">
                                                    {'{last_name}'}
                                                </code>{' '}
                                                <code className="bg-muted px-1 rounded">
                                                    {'{email}'}
                                                </code>
                                            </span>
                                        </div>

                                        {/* Subject */}
                                        <div>
                                            <label
                                                htmlFor="broadcast-subject"
                                                className="block text-xs font-medium text-muted-foreground mb-1"
                                            >
                                                {l('Тема письма', 'Email subject', 'E-pasta tēma')}
                                            </label>
                                            <Input
                                                id="broadcast-subject"
                                                value={bSubject}
                                                onChange={(e) => setBSubject(e.target.value)}
                                                placeholder={l(
                                                    'Например: Привет, {first_name}! Специальное предложение для вас',
                                                    'For example: Hi, {first_name}! A special offer for you',
                                                    'Piemēram: Sveiki, {first_name}! Īpašs piedāvājums jums'
                                                )}
                                            />
                                        </div>

                                        {/* Body with edit/preview tabs */}
                                        <div>
                                            <div className="flex items-center justify-between mb-1">
                                                <label
                                                    htmlFor="broadcast-body"
                                                    className="text-xs font-medium text-muted-foreground"
                                                >
                                                    {l(
                                                        'Текст письма',
                                                        'Email body',
                                                        'E-pasta teksts'
                                                    )}
                                                </label>
                                                <div className="flex rounded-md border border-border overflow-hidden text-xs">
                                                    {(['edit', 'preview'] as const).map((t) => (
                                                        <button
                                                            key={t}
                                                            type="button"
                                                            onClick={() => setBTab(t)}
                                                            className={`px-3 py-1 transition-colors ${
                                                                bTab === t
                                                                    ? 'bg-primary text-primary-foreground'
                                                                    : 'text-muted-foreground hover:bg-gray-50 dark:hover:bg-gray-800'
                                                            }`}
                                                        >
                                                            {t === 'edit'
                                                                ? l(
                                                                      'Редактор',
                                                                      'Editor',
                                                                      'Redaktors'
                                                                  )
                                                                : l(
                                                                      'Предпросмотр',
                                                                      'Preview',
                                                                      'Priekšskatījums'
                                                                  )}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>

                                            {bTab === 'edit' ? (
                                                <>
                                                    <Textarea
                                                        id="broadcast-body"
                                                        rows={7}
                                                        value={bBody}
                                                        onChange={(e) => setBBody(e.target.value)}
                                                        placeholder={l(
                                                            'Здравствуйте, {first_name}!\n\nПишем вам по поводу...',
                                                            'Hello, {first_name}!\n\nWe are writing to you about...',
                                                            'Sveiki, {first_name}!\n\nRakstām jums par...'
                                                        )}
                                                        className="w-full resize-none text-sm"
                                                    />
                                                    <fieldset className="mt-4 space-y-3 rounded-md border border-border p-3" disabled={bSending}>
                                                        <legend className="px-1 text-sm font-medium">
                                                            {l('Рекламный баннер (необязательно)', 'Promotional banner (optional)', 'Reklāmas baneris (pēc izvēles)')}
                                                        </legend>
                                                        <p className="text-xs text-muted-foreground">
                                                            {l('JPEG или PNG, до 1 МБ', 'JPEG or PNG, up to 1 MB', 'JPEG vai PNG, līdz 1 MB')}
                                                        </p>
                                                        <input
                                                            ref={bannerInput}
                                                            type="file"
                                                            accept={BROADCAST_BANNER_ACCEPT}
                                                            hidden
                                                            onChange={(event) => {
                                                                const file = event.currentTarget.files?.[0];
                                                                event.currentTarget.value = '';
                                                                if (file) void uploadBanner(file);
                                                            }}
                                                        />
                                                        <div className="flex flex-wrap gap-2">
                                                            <Button type="button" size="sm" variant="outline" disabled={bannerUploading} onClick={() => bannerInput.current?.click()}>
                                                                {bannerUploading
                                                                    ? l('Загрузка…', 'Uploading…', 'Augšupielādē…')
                                                                    : bBanner ? l('Заменить', 'Replace', 'Aizstāt') : l('Загрузить изображение', 'Upload image', 'Augšupielādēt attēlu')}
                                                            </Button>
                                                            {bBanner && (
                                                                <Button type="button" size="sm" variant="outline" disabled={bannerUploading} onClick={removeBanner}>
                                                                    {l('Удалить', 'Remove', 'Noņemt')}
                                                                </Button>
                                                            )}
                                                            <Button type="button" size="sm" variant="outline"
                                                                disabled={bannerUploading || library?.status === 'loading'}
                                                                aria-expanded={library !== null} aria-controls="broadcast-banner-library"
                                                                onClick={() => void toggleBannerLibrary()}>
                                                                {library
                                                                    ? l('Закрыть список', 'Close list', 'Aizvērt sarakstu')
                                                                    : l('Выбрать загруженный баннер', 'Choose an uploaded banner', 'Izvēlēties augšupielādētu baneri')}
                                                            </Button>
                                                        </div>
                                                        {library && (
                                                            <div id="broadcast-banner-library" className="max-h-60 overflow-y-auto" aria-busy={library.status === 'loading'}>
                                                                {library.status === 'loading' && (
                                                                    <p role="status">{l('Загружаем баннеры…', 'Loading banners…', 'Ielādē banerus…')}</p>
                                                                )}
                                                                {library.status === 'error' && (
                                                                    <p role="alert" className="text-sm text-destructive">
                                                                        {l('Не удалось загрузить список баннеров.', 'Could not load the banner list.', 'Neizdevās ielādēt baneru sarakstu.')}
                                                                    </p>
                                                                )}
                                                                {library.status === 'ready' && (
                                                                    library.files.length ? (
                                                                        <div className="grid grid-cols-2 gap-2 p-1 sm:grid-cols-3">
                                                                            {library.files.map(({ name, createdAt }) => {
                                                                                const date = new Date(createdAt).toLocaleString(locale);
                                                                                return (
                                                                                    <Button key={name} type="button" variant="outline" disabled={bannerUploading}
                                                                                        className="h-auto min-w-0 flex-col whitespace-normal p-2 text-xs"
                                                                                        aria-label={`${l('Выбрать баннер', 'Select banner', 'Izvēlēties baneri')} · ${date}`}
                                                                                        onClick={() => { selectBanner(name); setLibrary(null); }}>
                                                                                        {/* Use the original media, as in the email preview. */}
                                                                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                                                                        <img src={`/api/media/${name}`} alt="" loading="lazy" className="h-16 w-full object-contain" />
                                                                                        <span>{date}</span>
                                                                                    </Button>
                                                                                );
                                                                            })}
                                                                        </div>
                                                                    ) : (
                                                                        <p className="text-sm text-muted-foreground">
                                                                            {l('Загруженных баннеров пока нет.', 'No banners have been uploaded yet.', 'Vēl nav augšupielādētu baneru.')}
                                                                        </p>
                                                                    )
                                                                )}
                                                            </div>
                                                        )}
                                                        {bannerError && (
                                                            <p role="alert" className="text-sm text-destructive">
                                                                {bannerError === 'size'
                                                                    ? l('Размер файла превышает 1 МБ.', 'The file exceeds 1 MB.', 'Faila lielums pārsniedz 1 MB.')
                                                                    : bannerError === 'format'
                                                                        ? l('Выберите корректный файл JPEG или PNG.', 'Choose a valid JPEG or PNG file.', 'Izvēlieties derīgu JPEG vai PNG failu.')
                                                                        : l('Загрузка не удалась. Попробуйте ещё раз.', 'Upload failed. Try again.', 'Augšupielāde neizdevās. Mēģiniet vēlreiz.')}
                                                            </p>
                                                        )}
                                                        {bBanner && (
                                                            <>
                                                                <div className="max-w-40">{bannerPreview}</div>
                                                                <label className="block space-y-1 text-sm">
                                                                    <span>{l('Описание изображения (обязательно)', 'Image description (required)', 'Attēla apraksts (obligāts)')}</span>
                                                                    <Input required maxLength={BROADCAST_BANNER_ALT_MAX_LENGTH} value={bBanner.alt}
                                                                        onChange={(event) => setBBanner({ ...bBanner, alt: event.target.value })} />
                                                                </label>
                                                                <label className="block space-y-1 text-sm">
                                                                    <span>{l('HTTPS-ссылка (необязательно)', 'HTTPS link (optional)', 'HTTPS saite (pēc izvēles)')}</span>
                                                                    <Input type="url" maxLength={BROADCAST_BANNER_URL_MAX_LENGTH} value={bBanner.link}
                                                                        aria-invalid={bannerLink === null}
                                                                        onChange={(event) => setBBanner({ ...bBanner, link: event.target.value })} />
                                                                    {bannerLink === null && (
                                                                        <span className="block text-xs text-destructive">
                                                                            {l('Введите полный адрес, начинающийся с https://.', 'Enter a full URL starting with https://.', 'Ievadiet pilnu adresi, kas sākas ar https://.')}
                                                                        </span>
                                                                    )}
                                                                </label>
                                                            </>
                                                        )}
                                                    </fieldset>
                                                </>
                                            ) : (
                                                <div className="space-y-2">
                                                    <Button type="button" size="sm" variant="outline" aria-pressed={mobilePreview} onClick={() => setMobilePreview(!mobilePreview)}>
                                                        {l('Мобильная ширина', 'Mobile width', 'Mobilais platums')}
                                                    </Button>
                                                    <div className={`mx-auto min-h-[176px] w-full rounded-lg border border-border bg-muted p-4 ${mobilePreview ? 'max-w-[360px]' : 'max-w-[600px]'}`}>
                                                        {bBody || bBanner ? (
                                                            <div className="space-y-1">
                                                                <p className="text-xs text-muted-foreground mb-3">
                                                                    {l('Тема:', 'Subject:', 'Tēma:')}{' '}
                                                                    <span className="text-foreground">
                                                                        {renderPreview(
                                                                            bSubject,
                                                                            sampleVars
                                                                        ) || '—'}
                                                                    </span>
                                                                </p>
                                                                <div className="text-sm text-foreground whitespace-pre-wrap leading-relaxed">
                                                                    {renderPreview(bBody, sampleVars)}
                                                                </div>
                                                                {bannerPreview && (
                                                                    <div className="pt-4">
                                                                        {bannerLink
                                                                            ? <a href={bannerLink} target="_blank" rel="noopener noreferrer">{bannerPreview}</a>
                                                                            : bannerPreview}
                                                                    </div>
                                                                )}
                                                                <p className="text-xs text-muted-foreground mt-4 pt-3 border-t border-border">
                                                                    {unsubscribeText}
                                                                </p>
                                                            </div>
                                                        ) : (
                                                            <p className="text-sm text-muted-foreground">
                                                                {l(
                                                                    'Введите текст письма в редакторе',
                                                                    'Enter the email text in the editor',
                                                                    'Ievadiet e-pasta tekstu redaktorā'
                                                                )}
                                                            </p>
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                        </div>

                                        {/* Send button + confirm dialog + result */}
                                        <div className="flex flex-wrap items-center gap-3 pt-1">
                                            <ConfirmActionDialog
                                                title={l(
                                                    'Подтвердите рассылку',
                                                    'Confirm broadcast',
                                                    'Apstipriniet izsūtni'
                                                )}
                                                description={l(
                                                    `Отправить письмо: ${audienceSummaryLabel(bAudience)} (${broadcastRecipientCount})? Получат только адреса с согласием на рекламу или подтверждённой подпиской и без отписки. Это действие нельзя отменить.`,
                                                    `Send the email: ${audienceSummaryLabel(bAudience)} (${broadcastRecipientCount})? Only addresses with marketing consent or a confirmed sign-up and no opt-out receive it. This cannot be undone.`,
                                                    `Nosūtīt e-pastu: ${audienceSummaryLabel(bAudience)} (${broadcastRecipientCount})? To saņems tikai adreses ar piekrišanu reklāmai vai apstiprinātu abonementu un bez atteikuma. Šo darbību nevar atsaukt.`
                                                )}
                                                confirmLabel={l('Отправить', 'Send', 'Nosūtīt')}
                                                cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                                                onConfirm={() => void sendBroadcast()}
                                                trigger={
                                                    <Button
                                                        disabled={!canSend}
                                                        className="bg-primary hover:bg-primary/90 text-primary-foreground"
                                                    >
                                                        {sendButtonLabel}
                                                    </Button>
                                                }
                                            />
                                            {!bSubject.trim() || !bBody.trim() ? (
                                                <span className="text-xs text-muted-foreground">
                                                    {l(
                                                        'Заполните тему и текст',
                                                        'Enter a subject and message',
                                                        'Ievadiet tēmu un tekstu'
                                                    )}
                                                </span>
                                            ) : null}
                                            {bTab === 'preview' && bBanner && (!bBanner.alt.trim() || bannerLink === null) && (
                                                <span className="text-xs text-destructive">
                                                    {l('Проверьте описание и ссылку баннера в редакторе.', 'Check the banner description and link in the editor.', 'Pārbaudiet banera aprakstu un saiti redaktorā.')}
                                                </span>
                                            )}
                                            <span className="text-xs text-muted-foreground">
                                                {l(
                                                    'Письмо получат только адреса с согласием на рекламу (или подтверждённой подпиской) и без отписки, по одному письму на адрес.',
                                                    'Only addresses with marketing consent (or a confirmed sign-up) and no opt-out receive it, one email per address.',
                                                    'E-pastu saņems tikai adreses ar piekrišanu reklāmai (vai apstiprinātu abonementu) un bez atteikuma, viena vēstule katrai adresei.'
                                                )}
                                            </span>
                                            {broadcastRecipientCount > BROADCAST_MAX_RECIPIENTS && (
                                                <span className="text-xs text-amber-700 dark:text-amber-400">
                                                    {bAudience === 'manual'
                                                        ? l(
                                                              `В одной рассылке допустимо не более ${BROADCAST_MAX_RECIPIENTS} получателей. Снимите часть отметок.`,
                                                              `A broadcast can have at most ${BROADCAST_MAX_RECIPIENTS} recipients. Unpick some addresses.`,
                                                              `Vienā izsūtnē drīkst būt ne vairāk kā ${BROADCAST_MAX_RECIPIENTS} saņēmēju. Noņemiet daļu atzīmju.`
                                                          )
                                                        : l(
                                                              `В одной рассылке допустимо не более ${BROADCAST_MAX_RECIPIENTS} получателей. Выберите более узкую аудиторию.`,
                                                              `A broadcast can have at most ${BROADCAST_MAX_RECIPIENTS} recipients. Select a narrower audience.`,
                                                              `Vienā izsūtnē drīkst būt ne vairāk kā ${BROADCAST_MAX_RECIPIENTS} saņēmēju. Izvēlieties šaurāku auditoriju.`
                                                          )}
                                                </span>
                                            )}
                                        </div>

                                        {/* Result */}
                                        {bResult && (
                                            <div
                                                className={`rounded-lg border px-4 py-3 ${
                                                    bResult.failed === 0
                                                        ? 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20'
                                                        : 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20'
                                                }`}
                                            >
                                                <p className="text-sm font-medium text-foreground">
                                                    {l(
                                                        'Рассылка завершена:',
                                                        'Broadcast completed:',
                                                        'Izsūtne pabeigta:'
                                                    )}{' '}
                                                    <span className="text-green-700 dark:text-green-400">
                                                        {bResult.sent}{' '}
                                                        {l('отправлено', 'sent', 'nosūtīti')}
                                                    </span>
                                                    {bResult.failed > 0 && (
                                                        <span className="text-red-600 dark:text-red-400">
                                                            {' '}
                                                            · {bResult.failed}{' '}
                                                            {l('ошибок', 'failed', 'kļūdas')}
                                                        </span>
                                                    )}
                                                </p>
                                                {((bResult.noConsent ?? 0) + (bResult.optedOut ?? 0)) > 0 && (
                                                    <p className="text-xs text-muted-foreground mt-1">
                                                        {l(
                                                            `Пропущено: нет согласия на рекламу — ${bResult.noConsent ?? 0}; отписаны — ${bResult.optedOut ?? 0}`,
                                                            `Skipped: no marketing consent — ${bResult.noConsent ?? 0}; unsubscribed — ${bResult.optedOut ?? 0}`,
                                                            `Izlaisti: nav piekrišanas reklāmai — ${bResult.noConsent ?? 0}; atteikušies — ${bResult.optedOut ?? 0}`
                                                        )}
                                                    </p>
                                                )}
                                                {(bResult.notEligible ?? 0) > 0 && (
                                                    <p className="text-xs text-muted-foreground mt-1">
                                                        {l(
                                                            `Не отправлено выбранным адресам, которые уже недоступны для рассылки: ${bResult.notEligible}`,
                                                            `Not sent to picked addresses that may no longer receive it: ${bResult.notEligible}`,
                                                            `Nav nosūtīts atlasītajām adresēm, kuras vairs nav pieejamas izsūtnei: ${bResult.notEligible}`
                                                        )}
                                                    </p>
                                                )}
                                                {bResult.failedEmails.length > 0 && (
                                                    <p className="text-xs text-muted-foreground mt-1">
                                                        {l(
                                                            'Не доставлено:',
                                                            'Not delivered:',
                                                            'Nav piegādāts:'
                                                        )}{' '}
                                                        {bResult.failedEmails.join(', ')}
                                                    </p>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        
        </>
    );
}

