'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import { useTranslation } from '@/lib/use-translation';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { reportAdminError } from '@/lib/admin-ui-errors';
import {
    narrowPlan, planRecipient,
    type AppExclusion, type DeliveryCounts, type EmailExclusion, type NotificationChannelChoice, type NotificationType,
} from '@/lib/notification-eligibility';
import { renderNotificationEmail } from '@/lib/mailings/render-email';
import { EmailPreview } from './EmailPreview';
import { isPromoFilter, type NotificationFilter } from './mailing-model';

const MAX_RECIPIENTS = 500;
const TITLE_MAX = 150;
const MESSAGE_MAX = 5000;
const isInternalPath = (value: string) => /^\/(?!\/)/u.test(value) && !/[\u0000-\u001f\u007f]/u.test(value);

type DbUser = {
    id: string;
    email: string;
    name: string | null;
    phone: string | null;
    cardNumber: string | null;
    notificationChannel: 'app' | 'email' | 'both';
    notificationsSubscribed: boolean;
    marketingConsent: boolean;
    newsletterSubscribed: boolean;
    marketingSuppressed: boolean;
};
type UploadedAsset = { path: string; name: string; size: number; mimeType: string };
type SendResult = {
    selected?: number;
    ineligibleSkipped?: number;
    appDelivered?: number;
    emailsPlanned?: number;
    emailsSent?: number;
    emailsFailed?: number;
    channelNotChosen?: { app: number; email: number };
    emailExcluded?: Record<EmailExclusion, number>;
    emailsStoppedAtSend?: { opted_out: number; no_consent: number };
};
type Preview = DeliveryCounts & {
    key: string;
    selected: number;
    ineligibleSkipped: number;
    unreachableIds: string[];
    unsubscribeAvailable: boolean;
    channelNotChosen: { app: number; email: number };
};

/**
 * «Уведомление клиентам»: accounts only, in the account and/or by email
 * (/api/admin/notifications/send). The server plans every call again; the badges here are a hint.
 */
export function NotificationComposer({ start }: { start: { type: NotificationType; filter: NotificationFilter } }): React.ReactElement {
    const { t } = useTranslation();
    const { l } = useAdminLocale();

    const [users, setUsers] = useState<DbUser[]>([]);
    const [usersLoading, setUsersLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<NotificationFilter>(start.filter);
    const [page, setPage] = useState(0);
    const [total, setTotal] = useState(0);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [title, setTitle] = useState('');
    const [message, setMessage] = useState('');
    const [type, setType] = useState<NotificationType>(start.type);
    const [channel, setChannel] = useState<NotificationChannelChoice>('both');
    const [link, setLink] = useState('');
    const [attachments, setAttachments] = useState<UploadedAsset[]>([]);
    const [uploading, setUploading] = useState(false);
    const [sending, setSending] = useState(false);
    // This API has no idempotency key: a ref stops a second click that lands before the re-render.
    const sendingRef = useRef(false);
    const [result, setResult] = useState<SendResult | null>(null);
    const [errors, setErrors] = useState<string[]>([]);
    const [sendError, setSendError] = useState('');
    const [preview, setPreview] = useState<Preview | null>(null);
    const [previewErrorKey, setPreviewErrorKey] = useState('');

    const emailReasonText = (reason: EmailExclusion): string => ({
        no_consent: l('нет согласия на рекламу и подписки newsletter', 'no marketing consent or newsletter sign-up', 'nav piekrišanas reklāmai un jaunumu abonementa'),
        opted_out: l('отписан от рассылок', 'unsubscribed from mailings', 'atteicies no sūtījumiem'),
        invalid_email: l('некорректный email', 'invalid email', 'nederīgs e-pasts'),
        notifications_off: l('уведомления не включены', 'notifications not enabled', 'paziņojumi nav ieslēgti'),
        channel: l('канал без email', 'channel without email', 'kanāls bez e-pasta'),
    })[reason];
    const appReasonText = (reason: AppExclusion): string => ({
        no_consent: l('нет согласия на рекламу', 'no marketing consent', 'nav piekrišanas reklāmai'),
        opted_out: l('отписан от рассылок', 'unsubscribed from mailings', 'atteicies no sūtījumiem'),
        notifications_off: l('уведомления не включены', 'notifications not enabled', 'paziņojumi nav ieslēgti'),
        channel: l('канал без кабинета', 'channel without account', 'kanāls bez konta'),
    })[reason];
    const channelLabel = (choice: NotificationChannelChoice): string => ({
        both: l('Email и кабинет — по настройкам клиента', 'Email and account — by each client’s settings', 'E-pasts un konts — pēc klienta iestatījumiem'),
        email: l('Только email', 'Email only', 'Tikai e-pasts'),
        app: l('Только личный кабинет', 'Account only', 'Tikai konts'),
    })[choice];

    const planFor = (u: DbUser) => narrowPlan(planRecipient(type, u), channel);
    const previewKey = `${type}|${channel}|${[...selectedIds].sort().join(',')}`;
    const currentPreview = preview?.key === previewKey ? preview : null;
    const isReachable = (u: DbUser) => { const plan = planFor(u); return plan.app || plan.email; };

    // Exact numbers from the server for this selection, type and channel (same planning as the send).
    useEffect(() => {
        if (selectedIds.size === 0) return;
        const controller = new AbortController();
        const ids = [...selectedIds];
        const requestKey = `${type}|${channel}|${[...ids].sort().join(',')}`;
        const timer = setTimeout(() => {
            fetch('/api/admin/notifications/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userIds: ids, type, channel, dryRun: true }),
                signal: controller.signal,
            })
                .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() as Promise<Omit<Preview, 'key'>>; })
                .then((data) => setPreview({ ...data, key: requestKey }))
                .catch((error) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setPreviewErrorKey(requestKey); });
        }, 400);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [selectedIds, type, channel]);

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            setUsersLoading(true);
            const params = new URLSearchParams({ take: '50', skip: String(page * 50) });
            if (search.trim()) params.set('search', search.trim());
            if (filter !== 'all') params.set('delivery', filter);
            fetch(`/api/admin/notifications/recipients?${params}`, { signal: controller.signal })
                .then((res) => { if (!res.ok) throw new Error('Failed to load users'); return res.json(); })
                .then((data) => {
                    if (Array.isArray(data.users)) {
                        setUsers(data.users);
                        setTotal(typeof data.total === 'number' ? data.total : data.users.length);
                    }
                })
                .catch((error) => {
                    if (!(error instanceof DOMException && error.name === 'AbortError')) {
                        reportAdminError(error, l('Получатели рассылки', 'Broadcast recipients', 'Izsūtnes saņēmēji'));
                    }
                })
                .finally(() => setUsersLoading(false));
        }, 300);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [filter, l, page, search]);

    const reachableUsers = users.filter(isReachable);
    const allFilteredSelected = reachableUsers.length > 0 && reachableUsers.every((u) => selectedIds.has(u.id));
    const toggleUser = (id: string) => setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else if (next.size < MAX_RECIPIENTS) next.add(id);
        return next;
    });
    const selectAll = () => setSelectedIds((prev) => {
        const next = new Set(prev);
        reachableUsers.forEach((u) => { if (next.size < MAX_RECIPIENTS) next.add(u.id); });
        return next;
    });
    const deselectAll = () => setSelectedIds((prev) => {
        const next = new Set(prev);
        users.forEach((u) => next.delete(u.id));
        return next;
    });
    const removeUnreachable = () => {
        if (!currentPreview?.unreachableIds.length) return;
        const drop = new Set(currentPreview.unreachableIds);
        setSelectedIds((prev) => new Set([...prev].filter((id) => !drop.has(id))));
    };

    const validate = (): string[] => {
        const errs: string[] = [];
        if (selectedIds.size === 0) errs.push(t('admin.notifications.error.noRecipients'));
        if (!title.trim()) errs.push(t('admin.notifications.error.noTitle'));
        if (!message.trim()) errs.push(t('admin.notifications.error.noMessage'));
        if (title.trim().length > TITLE_MAX) errs.push(l(`Заголовок: не более ${TITLE_MAX} символов`, `Title: maximum ${TITLE_MAX} characters`, `Virsraksts: ne vairāk kā ${TITLE_MAX} rakstzīmes`));
        if (message.trim().length > MESSAGE_MAX) errs.push(l(`Текст: не более ${MESSAGE_MAX} символов`, `Message: maximum ${MESSAGE_MAX} characters`, `Teksts: ne vairāk kā ${MESSAGE_MAX} rakstzīmes`));
        if (link.trim() && !isInternalPath(link.trim())) errs.push(l('Допустим только внутренний путь, начинающийся с /', 'Only an internal path beginning with / is allowed', 'Atļauts tikai iekšējs ceļš, kas sākas ar /'));
        return errs;
    };
    const formErrors = validate();

    const handleSend = async () => {
        if (sendingRef.current) return;
        setResult(null);
        setSendError('');
        const errs = validate();
        if (errs.length > 0) { setErrors(errs); return; }
        setErrors([]);
        sendingRef.current = true;
        setSending(true);
        try {
            const res = await fetch('/api/admin/notifications/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    userIds: [...selectedIds],
                    title: title.trim(),
                    message: message.trim(),
                    type,
                    channel,
                    link: link.trim() || undefined,
                    attachments: attachments.map(({ path, name }) => ({ path, name })),
                }),
            });
            let data: Record<string, unknown> = {};
            try { data = await res.json(); } catch {}
            if (!res.ok) {
                setSendError(data.error === 'unsubscribe_unavailable'
                    ? l('Рекламный email не отправлен: не настроена ссылка отписки.', 'Marketing email not sent: the unsubscribe link is not configured.', 'Reklāmas e-pasts nav nosūtīts: nav iestatīta atteikšanās saite.')
                    : typeof data.error === 'string' ? data.error : 'Error');
            } else {
                setResult(data as SendResult);
            }
        } catch {
            setSendError(l('Ошибка сети', 'Network error', 'Tīkla kļūda'));
        } finally {
            sendingRef.current = false;
            setSending(false);
        }
    };

    const uploadAsset = async (file: File): Promise<UploadedAsset> => {
        const form = new FormData();
        form.set('file', file);
        form.set('kind', 'attachment');
        const response = await fetch('/api/admin/notifications/assets', { method: 'POST', body: form });
        const data = await response.json() as UploadedAsset & { error?: string };
        if (!response.ok) throw new Error(data.error ?? 'upload_failed');
        return data;
    };
    const handleAttachmentUpload = async (files: FileList | null) => {
        if (!files?.length) return;
        if (attachments.length + files.length > 3) { setSendError(l('Не более 3 вложений', 'Maximum 3 attachments', 'Ne vairāk kā 3 pielikumi')); return; }
        setUploading(true); setSendError('');
        try {
            const uploaded: UploadedAsset[] = [];
            for (const file of Array.from(files)) uploaded.push(await uploadAsset(file));
            setAttachments((current) => [...current, ...uploaded]);
        } catch (error) {
            setSendError(error instanceof Error ? error.message : 'upload_failed');
        } finally {
            setUploading(false);
        }
    };

    const safeLink = link.trim() && isInternalPath(link.trim()) ? link.trim() : null;
    const previewHtml = title.trim() || message.trim()
        ? renderNotificationEmail({ title: title.trim(), message: message.trim(), type, link: safeLink, unsubUrl: type === 'promo' ? '#' : null }).html
        : null;
    const reasons = <R extends string>(record: Record<R, number>, text: (reason: R) => string) =>
        (Object.entries(record) as [R, number][]).filter(([, n]) => n > 0).map(([reason, n]) => `${text(reason)} — ${n}`).join('; ');
    const canSend = !sending && !uploading && selectedIds.size > 0 && selectedIds.size <= MAX_RECIPIENTS && formErrors.length === 0
        && currentPreview !== null && (currentPreview.app > 0 || currentPreview.email > 0) && currentPreview.unsubscribeAvailable;

    return (
        <div className="mailing-notification grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="space-y-4 rounded-lg border border-border bg-card p-5" aria-label={l('Получатели', 'Recipients', 'Saņēmēji')}>
                <div>
                    <label htmlFor="mailing-notification-search" className="mb-1 block text-sm font-medium">{t('admin.notifications.form.search')}</label>
                    <Input id="mailing-notification-search" placeholder={t('admin.notifications.form.searchPlaceholder')} value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} />
                </div>
                <div>
                    <p className="mb-1 block text-sm font-medium">{l('Фильтр по настройкам клиентов', 'Filter by client settings', 'Filtrs pēc klientu iestatījumiem')}</p>
                    <Select value={filter} onValueChange={(value) => {
                        const next = value as NotificationFilter;
                        setFilter(next);
                        setPage(0);
                        if (isPromoFilter(next)) setType('promo');
                    }}>
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">{l('Все клиенты', 'All clients', 'Visi klienti')}</SelectItem>
                            <SelectItem value="email">{l('Email', 'Email', 'E-pasts')}</SelectItem>
                            <SelectItem value="app">{l('Кабинет', 'Account', 'Konts')}</SelectItem>
                            <SelectItem value="both">{l('Email и кабинет', 'Email and account', 'E-pasts un konts')}</SelectItem>
                            <SelectItem value="disabled">{l('Уведомления не включены', 'Notifications not enabled', 'Paziņojumi nav ieslēgti')}</SelectItem>
                            <SelectItem value="promo_email">{l('Promo: доступен рекламный email', 'Promo: marketing email allowed', 'Promo: reklāmas e-pasts atļauts')}</SelectItem>
                            <SelectItem value="promo_app">{l('Promo: доступно в кабинете', 'Promo: allowed in account', 'Promo: atļauts kontā')}</SelectItem>
                        </SelectContent>
                    </Select>
                    <p className="mt-2 text-xs text-muted-foreground">
                        {l('Здесь только клиенты с аккаунтом. Подписчики newsletter без аккаунта — в сценарии «Рекламное письмо».', 'Only clients with an account are listed here. Newsletter subscribers without an account are in the «Marketing email» scenario.', 'Šeit ir tikai klienti ar kontu. Jaunumu abonenti bez konta ir scenārijā «Reklāmas e-pasts».')}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={allFilteredSelected ? deselectAll : selectAll}>
                        {allFilteredSelected ? t('admin.notifications.form.clearSelection') : t('admin.notifications.form.selectAll')}
                    </Button>
                    {selectedIds.size > 0 && (
                        <>
                            <span className="inline-flex items-center rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
                                {t('admin.notifications.form.selectedCount', undefined, { count: selectedIds.size })} / {MAX_RECIPIENTS}
                            </span>
                            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs text-muted-foreground" onClick={() => setSelectedIds(new Set())}>
                                {t('admin.notifications.form.clearSelection')}
                            </Button>
                        </>
                    )}
                </div>

                <div className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border">
                    {usersLoading ? (
                        <p className="px-4 py-3 text-sm text-muted-foreground">{t('common.loading')}</p>
                    ) : users.length === 0 ? (
                        <p className="px-4 py-3 text-sm text-muted-foreground">{t('admin.notifications.form.noUsers')}</p>
                    ) : users.map((u) => {
                        const plan = planFor(u);
                        const reachable = plan.app || plan.email;
                        const selected = selectedIds.has(u.id);
                        return (
                            <label key={u.id} className={`flex items-center gap-3 px-4 py-2.5 hover:bg-muted/50 ${reachable || selected ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                                <Checkbox checked={selected} disabled={!reachable && !selected} onCheckedChange={() => toggleUser(u.id)} />
                                <div className="min-w-0 flex-1">
                                    <p className="truncate font-mono text-sm">{u.email}</p>
                                    {u.name && <p className="truncate text-xs text-muted-foreground">{u.name}</p>}
                                    {(u.phone || u.cardNumber) && <p className="truncate text-xs text-muted-foreground">{[u.phone, u.cardNumber].filter(Boolean).join(' · ')}</p>}
                                    <p className="text-xs">
                                        <span className={plan.email ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                                            Email: {plan.email ? '✓' : `✗ ${plan.emailReason ? emailReasonText(plan.emailReason) : l('не выбран канал', 'channel not chosen', 'kanāls nav izvēlēts')}`}
                                        </span>
                                        {' · '}
                                        <span className={plan.app ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                                            {l('Кабинет', 'Account', 'Konts')}: {plan.app ? '✓' : `✗ ${plan.appReason ? appReasonText(plan.appReason) : l('не выбран канал', 'channel not chosen', 'kanāls nav izvēlēts')}`}
                                        </span>
                                    </p>
                                </div>
                            </label>
                        );
                    })}
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <Button variant="outline" size="sm" disabled={page === 0 || usersLoading} onClick={() => setPage((p) => p - 1)} aria-label={l('Назад', 'Previous', 'Atpakaļ')}>←</Button>
                    <span>{page + 1} / {Math.max(1, Math.ceil(total / 50))} · {total}</span>
                    <Button variant="outline" size="sm" disabled={(page + 1) * 50 >= total || usersLoading} onClick={() => setPage((p) => p + 1)} aria-label={l('Вперёд', 'Next', 'Uz priekšu')}>→</Button>
                </div>

                {selectedIds.size > 0 && (
                    <div className="space-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs" aria-live="polite">
                        {!currentPreview ? (
                            previewErrorKey === previewKey
                                ? <p className="text-destructive">{l('Не удалось рассчитать получателей. Сервер проверит всё при отправке.', 'Could not calculate recipients. The server checks everything when sending.', 'Neizdevās aprēķināt saņēmējus. Serveris visu pārbaudīs sūtīšanas brīdī.')}</p>
                                : <p className="text-muted-foreground">{t('common.loading')}</p>
                        ) : (
                            <>
                                <p className="text-sm font-medium">
                                    {l(
                                        `Тип ${type}: email получат ${currentPreview.email}, в кабинет — ${currentPreview.app} из ${currentPreview.selected}`,
                                        `Type ${type}: ${currentPreview.email} will get the email, ${currentPreview.app} in the account, of ${currentPreview.selected}`,
                                        `Tips ${type}: e-pastu saņems ${currentPreview.email}, kontā — ${currentPreview.app} no ${currentPreview.selected}`,
                                    )}
                                </p>
                                {reasons(currentPreview.emailExcluded, emailReasonText) && <p className="text-muted-foreground">{l('Без email', 'No email', 'Bez e-pasta')}: {reasons(currentPreview.emailExcluded, emailReasonText)}</p>}
                                {reasons(currentPreview.appExcluded, appReasonText) && <p className="text-muted-foreground">{l('Без кабинета', 'Not in account', 'Ne kontā')}: {reasons(currentPreview.appExcluded, appReasonText)}</p>}
                                {(currentPreview.channelNotChosen.app + currentPreview.channelNotChosen.email) > 0 && (
                                    <p className="text-muted-foreground">
                                        {l(
                                            `Не выбранный канал: email — ${currentPreview.channelNotChosen.email}, кабинет — ${currentPreview.channelNotChosen.app}`,
                                            `Channel not chosen: email — ${currentPreview.channelNotChosen.email}, account — ${currentPreview.channelNotChosen.app}`,
                                            `Neizvēlēts kanāls: e-pasts — ${currentPreview.channelNotChosen.email}, konts — ${currentPreview.channelNotChosen.app}`,
                                        )}
                                    </p>
                                )}
                                {currentPreview.ineligibleSkipped > 0 && (
                                    <p className="text-muted-foreground">{l(`Не являются активными клиентами: ${currentPreview.ineligibleSkipped}`, `Not active customers: ${currentPreview.ineligibleSkipped}`, `Nav aktīvi klienti: ${currentPreview.ineligibleSkipped}`)}</p>
                                )}
                                {currentPreview.unreachableIds.length > 0 && (
                                    <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs text-amber-700 dark:text-amber-400" onClick={removeUnreachable}>
                                        {l(`Убрать из выбора тех, кто ничего не получит (${currentPreview.unreachableIds.length})`, `Remove those who will receive nothing (${currentPreview.unreachableIds.length})`, `Noņemt tos, kuri neko nesaņems (${currentPreview.unreachableIds.length})`)}
                                    </Button>
                                )}
                                {!currentPreview.unsubscribeAvailable && (
                                    <p className="font-medium text-destructive">
                                        {l('Рекламный email сейчас нельзя отправить: не настроена ссылка отписки (NEWSLETTER_UNSUB_SECRET).', 'Marketing email cannot be sent now: the unsubscribe link is not configured (NEWSLETTER_UNSUB_SECRET).', 'Reklāmas e-pastu pašlaik nevar nosūtīt: nav iestatīta atteikšanās saite (NEWSLETTER_UNSUB_SECRET).')}
                                    </p>
                                )}
                            </>
                        )}
                    </div>
                )}
            </section>

            <section className="space-y-4 rounded-lg border border-border bg-card p-5" aria-label={l('Сообщение', 'Message', 'Ziņa')}>
                <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                        <p className="mb-1 block text-sm font-medium">{t('admin.notifications.form.type')}</p>
                        <Select value={type} onValueChange={(v) => { if (isPromoFilter(filter) && v !== 'promo') return; setType(v as NotificationType); }}>
                            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="info" disabled={isPromoFilter(filter)}>info</SelectItem>
                                <SelectItem value="success" disabled={isPromoFilter(filter)}>success</SelectItem>
                                <SelectItem value="warning" disabled={isPromoFilter(filter)}>warning</SelectItem>
                                <SelectItem value="promo">promo</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                    <div>
                        <p className="mb-1 block text-sm font-medium">{l('Канал доставки', 'Delivery channel', 'Piegādes kanāls')}</p>
                        <Select value={channel} onValueChange={(v) => setChannel(v as NotificationChannelChoice)}>
                            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                {(['both', 'email', 'app'] as const).map((choice) => <SelectItem key={choice} value={choice}>{channelLabel(choice)}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>
                </div>
                <p className="text-xs text-muted-foreground">
                    {l(
                        'Выбор канала только сужает доставку: клиент получит сообщение лишь по тем каналам, которые разрешены его настройками и согласиями. Promo email — при согласии на рекламу или подтверждённой подписке и без отписки; promo в кабинете — только при согласии в аккаунте.',
                        'The channel choice only narrows delivery: a client gets the message only through channels their settings and consents allow. Promo email needs marketing consent or a confirmed sign-up and no opt-out; promo in the account needs the account’s own consent.',
                        'Kanāla izvēle tikai sašaurina piegādi: klients saņem ziņu tikai pa kanāliem, ko atļauj viņa iestatījumi un piekrišanas. Promo e-pastam vajadzīga piekrišana reklāmai vai apstiprināts abonements un nav atteikuma; promo kontā — tikai piekrišana kontā.'
                    )}
                </p>
                {isPromoFilter(filter) && (
                    <p className="text-xs text-muted-foreground">
                        {l('Фильтр «Promo» показывает получателей рекламы, поэтому тип — promo.', 'The «Promo» filter lists who may receive promo, so the type is promo.', 'Filtrs «Promo» rāda reklāmas saņēmējus, tāpēc tips ir promo.')}
                    </p>
                )}
                <div>
                    <label htmlFor="mailing-notification-title" className="mb-1 block text-sm font-medium">{t('admin.notifications.form.title')}<span className="ml-0.5 text-destructive">*</span></label>
                    <Input id="mailing-notification-title" placeholder={t('admin.notifications.form.titlePlaceholder')} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TITLE_MAX} />
                    <p className="mt-1 text-right text-xs text-muted-foreground">{title.length} / {TITLE_MAX}</p>
                </div>
                <div>
                    <label htmlFor="mailing-notification-message" className="mb-1 block text-sm font-medium">{t('admin.notifications.form.message')}<span className="ml-0.5 text-destructive">*</span></label>
                    <Textarea id="mailing-notification-message" placeholder={t('admin.notifications.form.messagePlaceholder')} value={message} onChange={(e) => setMessage(e.target.value)} rows={4} maxLength={MESSAGE_MAX} />
                    <p className="mt-1 text-right text-xs text-muted-foreground">{message.length} / {MESSAGE_MAX}</p>
                </div>
                <div>
                    <label htmlFor="mailing-notification-link" className="mb-1 block text-sm font-medium">{t('admin.notifications.form.link')}</label>
                    <Input id="mailing-notification-link" placeholder={t('admin.notifications.form.linkPlaceholder')} value={link} onChange={(e) => setLink(e.target.value)} />
                </div>
                <div className="space-y-3 rounded-lg border border-border p-3">
                    <div>
                        <p className="text-sm font-medium">{l('Вложения', 'Attachments', 'Pielikumi')} ({attachments.length}/3)</p>
                        <p className="text-xs text-muted-foreground">{l('PDF или изображения · до 10 MB каждый, до 20 MB суммарно', 'PDF or images · up to 10 MB each, 20 MB total', 'PDF vai attēli · līdz 10 MB katram, kopā līdz 20 MB')}</p>
                    </div>
                    <Input type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={uploading || attachments.length >= 3}
                        aria-label={l('Добавить вложения', 'Add attachments', 'Pievienot pielikumus')}
                        onChange={(event) => { void handleAttachmentUpload(event.target.files); event.target.value = ''; }} className="text-xs" />
                    {attachments.map((file) => (
                        <div key={file.path} className="flex items-center justify-between gap-2 rounded bg-muted px-2 py-1 text-xs">
                            <span className="truncate">📎 {file.name}</span>
                            <Button type="button" variant="ghost" size="sm" className="h-6 px-2" aria-label={l('Убрать вложение', 'Remove attachment', 'Noņemt pielikumu')}
                                onClick={() => setAttachments((items) => items.filter((item) => item.path !== file.path))}>×</Button>
                        </div>
                    ))}
                </div>

                <div className="space-y-1">
                    <p className="text-sm font-medium">{l('Предпросмотр email', 'Email preview', 'E-pasta priekšskatījums')}</p>
                    <EmailPreview subject={title.trim()} html={previewHtml} />
                    {attachments.length > 0 && <p className="text-xs text-muted-foreground">{l('Вложения', 'Attachments', 'Pielikumi')}: {attachments.map((a) => a.name).join(', ')}</p>}
                </div>

                {errors.length > 0 && (
                    <div role="alert" className="space-y-1 rounded-md border border-red-200 bg-red-50 px-4 py-3 dark:border-red-800 dark:bg-red-900/30">
                        {errors.map((err) => <p key={err} className="text-sm text-red-800 dark:text-red-200">{err}</p>)}
                    </div>
                )}
                {sendError && (
                    <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-200">{sendError}</div>
                )}
                {result && (
                    <div role="status" className="space-y-1 rounded-md border border-green-200 bg-green-50 px-4 py-3 dark:border-green-800 dark:bg-green-900/30">
                        <p className="text-sm text-green-800 dark:text-green-200">
                            {l(
                                `Выбрано: ${result.selected ?? 0}; в кабинет: ${result.appDelivered ?? 0}; email запланировано: ${result.emailsPlanned ?? 0}`,
                                `Selected: ${result.selected ?? 0}; in account: ${result.appDelivered ?? 0}; emails planned: ${result.emailsPlanned ?? 0}`,
                                `Izvēlēti: ${result.selected ?? 0}; kontā: ${result.appDelivered ?? 0}; e-pasti plānoti: ${result.emailsPlanned ?? 0}`,
                            )}
                        </p>
                        {result.emailExcluded && reasons(result.emailExcluded, emailReasonText) && (
                            <p className="text-sm text-yellow-800 dark:text-yellow-200">{l('Без email', 'No email', 'Bez e-pasta')}: {reasons(result.emailExcluded, emailReasonText)}</p>
                        )}
                        {((result.emailsStoppedAtSend?.opted_out ?? 0) + (result.emailsStoppedAtSend?.no_consent ?? 0)) > 0 && (
                            <p className="text-sm font-medium text-red-700 dark:text-red-300">
                                {l(
                                    `Остановлено при отправке (отписка или отзыв согласия во время рассылки): ${(result.emailsStoppedAtSend?.opted_out ?? 0) + (result.emailsStoppedAtSend?.no_consent ?? 0)}`,
                                    `Stopped at send time (opt-out or consent withdrawn during the send): ${(result.emailsStoppedAtSend?.opted_out ?? 0) + (result.emailsStoppedAtSend?.no_consent ?? 0)}`,
                                    `Apturēti sūtīšanas brīdī (atteikums vai atsaukta piekrišana sūtīšanas laikā): ${(result.emailsStoppedAtSend?.opted_out ?? 0) + (result.emailsStoppedAtSend?.no_consent ?? 0)}`,
                                )}
                            </p>
                        )}
                        {result.emailsSent !== undefined && <p className="text-sm text-green-800 dark:text-green-200">{t('admin.notifications.resultEmailsSent', undefined, { count: result.emailsSent })}</p>}
                        {(result.emailsFailed ?? 0) > 0 && <p className="text-sm text-yellow-800 dark:text-yellow-200">{t('admin.notifications.resultEmailsFailed', undefined, { count: result.emailsFailed ?? 0 })}</p>}
                    </div>
                )}

                <ConfirmActionDialog
                    title={l('Подтвердите отправку', 'Confirm sending', 'Apstipriniet nosūtīšanu')}
                    description={currentPreview ? l(
                        `Уведомление типа ${type}, канал: ${channelLabel(channel)}. Email получат ${currentPreview.email}, в кабинет — ${currentPreview.app} из ${currentPreview.selected}${attachments.length ? `, вложений: ${attachments.length}` : ''}. Это действие нельзя отменить.`,
                        `Notification of type ${type}, channel: ${channelLabel(channel)}. ${currentPreview.email} will get the email, ${currentPreview.app} in the account, of ${currentPreview.selected}${attachments.length ? `, attachments: ${attachments.length}` : ''}. This cannot be undone.`,
                        `Paziņojums, tips ${type}, kanāls: ${channelLabel(channel)}. E-pastu saņems ${currentPreview.email}, kontā — ${currentPreview.app} no ${currentPreview.selected}${attachments.length ? `, pielikumi: ${attachments.length}` : ''}. Šo darbību nevar atsaukt.`,
                    ) : ''}
                    confirmLabel={l('Отправить', 'Send', 'Nosūtīt')}
                    cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                    onConfirm={() => void handleSend()}
                    trigger={
                        <Button disabled={!canSend} className="w-full">
                            {sending ? t('admin.notifications.form.sending') : t('admin.notifications.form.send')}
                        </Button>
                    }
                />
                {selectedIds.size > 0 && formErrors.length > 0 && (
                    <p className="text-xs text-muted-foreground">{formErrors.join(' · ')}</p>
                )}
            </section>
        </div>
    );
}
