'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useCampaignKey } from './campaign-key';
import { needsHistoryCheck } from './send-feedback-model';
import { reportAdminError } from '@/lib/admin-ui-errors';
import { useAdminLocale } from '@/lib/use-admin-locale';
import {
    narrowPlan, planRecipient,
    type DeliveryCounts, type EmailExclusion, type NotificationChannelChoice, type NotificationType,
} from '@/lib/notification-eligibility';
import type { MailHint } from './editor/mail-editor-model';
import type { MailDraft } from './editor/useMailDraft';
import { audienceBlocker, mailingBlockers } from './mailing-blockers';
import type { DraftSendBridge } from './useDraftPersistence';
import type { NotificationFilter } from './mailing-model';
import {
    ACCOUNT_MAX_RECIPIENTS, MAX_ATTACHMENTS, accountSendBody, cardFromLetter, cardHasContent, channelCreatesCard,
    channelSendsEmail, contentProblems, emptyAccountCard, type AccountCard, type UploadedAttachment,
} from './account-send-model';

const PAGE_SIZE = 50;

export type AccountUser = {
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
/** The server's dry-run for the selection, type and channel (same planning as the send). */
export type AccountPreview = DeliveryCounts & {
    key: string;
    selected: number;
    ineligibleSkipped: number;
    unreachableIds: string[];
    unsubscribeAvailable: boolean;
    channelNotChosen: { app: number; email: number };
    /** Letters actually sent: one per address (absent from an older server). */
    emailAddresses?: number;
};
export type AccountSendResult = {
    selected?: number;
    ineligibleSkipped?: number;
    appDelivered?: number;
    emailsUnknown?: number;
    emailsPlanned?: number;
    emailsSent?: number;
    emailsFailed?: number;
    emailsSharedAddress?: number;
    channelNotChosen?: { app: number; email: number };
    emailExcluded?: Record<EmailExclusion, number>;
    emailsStoppedAtSend?: { opted_out: number; no_consent: number };
};

/**
 * A send to clients with an account through /api/admin/notifications/send: the account list
 * (/api/admin/notifications/recipients), the selection (≤ 500), the server's dry-run for it, the
 * channel, the account card, attachments and the send. Used by the marketing audience
 * «клиенты с аккаунтом» (type promo) and by «Служебное уведомление».
 */
type AccountSendOptions = {
    type: NotificationType
    draft: MailDraft
    initialFilter: NotificationFilter
    /** Whether this path is in use: nothing is loaded while it is not (e.g. a broadcast audience). */
    active: boolean
    /** The recipients, channel, card and attachments of an opened saved draft (stage 4b). */
    initial?: { selectedIds: string[]; channel: NotificationChannelChoice; card: AccountCard; attachments: UploadedAttachment[] }
    /** Sends the saved draft instead of the form's fields (stage 4b). */
    draftSend?: DraftSendBridge
};

function useAccountSendState({ type, draft, initialFilter, active, initial, draftSend }: AccountSendOptions) {
    const { l } = useAdminLocale();
    const [users, setUsers] = useState<AccountUser[]>([]);
    const [usersLoading, setUsersLoading] = useState(true);
    const [search, setSearchState] = useState('');
    const [filter, setFilterState] = useState<NotificationFilter>(initialFilter);
    const [page, setPage] = useState(0);
    const [total, setTotal] = useState(0);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(initial?.selectedIds ?? []));
    const [channel, setChannelState] = useState<NotificationChannelChoice>(initial?.channel ?? 'both');
    const [card, setCardState] = useState<AccountCard>(() => initial?.card ?? emptyAccountCard());
    const [attachments, setAttachments] = useState<UploadedAttachment[]>(initial?.attachments ?? []);
    const [uploading, setUploading] = useState(false);
    const [uploadError, setUploadError] = useState('');
    const [preview, setPreview] = useState<AccountPreview | null>(null);
    const [previewErrorKey, setPreviewErrorKey] = useState('');
    const [previewAttempt, setPreviewAttempt] = useState(0);
    // Refreshed after a send: consents and opt-outs may have changed meanwhile.
    const [version, setVersion] = useState(0);
    const [sending, setSending] = useState(false);
    const sendingRef = useRef(false);
    const campaignKey = useCampaignKey();
    const [result, setResult] = useState<AccountSendResult | null>(null);
    // A refusal is shown while the content it was about is unchanged.
    const [sendError, setSendError] = useState<{ hint: MailHint; key: string } | null>(null);
    const [sentKey, setSentKey] = useState<string | null>(null);

    const setSearch = (value: string) => { setSearchState(value); setPage(0); };
    const setFilter = (value: NotificationFilter) => { setFilterState(value); setPage(0); };
    const setChannel = (value: NotificationChannelChoice) => setChannelState(value);
    const setCard = (update: Partial<AccountCard>) => setCardState((current) => ({ ...current, ...update }));
    const fillCardFromLetter = () => setCardState(cardFromLetter(draft.subject, draft.docForSend));

    useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            setUsersLoading(true);
            const params = new URLSearchParams({ take: String(PAGE_SIZE), skip: String(page * PAGE_SIZE) });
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
                        reportAdminError(error, l('Получатели рассылки', 'Mailing recipients', 'Izsūtnes saņēmēji'));
                    }
                })
                .finally(() => setUsersLoading(false));
        }, 300);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [active, filter, l, page, search, version]);

    const previewKey = `${type}|${channel}|${version}|${[...selectedIds].sort().join(',')}`;
    useEffect(() => {
        if (!active || selectedIds.size === 0) return;
        const controller = new AbortController();
        const ids = [...selectedIds];
        const requestKey = `${type}|${channel}|${version}|${[...ids].sort().join(',')}`;
        const timer = setTimeout(() => {
            fetch('/api/admin/notifications/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userIds: ids, type, channel, dryRun: true }),
                signal: controller.signal,
            })
                .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() as Promise<Omit<AccountPreview, 'key'>>; })
                .then((data) => setPreview({ ...data, key: requestKey }))
                .catch((error) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setPreviewErrorKey(requestKey); });
        }, 400);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [active, selectedIds, type, channel, version, previewAttempt]);
    const currentPreview = preview?.key === previewKey ? preview : null;
    const previewFailed = !currentPreview && previewErrorKey === previewKey;
    const retryPreview = () => { setPreviewErrorKey(''); setPreviewAttempt((n) => n + 1); };

    /** A hint for the list; the server plans again for the dry-run and the send. */
    const planFor = (u: AccountUser) => narrowPlan(planRecipient(type, u), channel);
    const isReachable = (u: AccountUser) => { const plan = planFor(u); return plan.app || plan.email; };
    const reachableOnPage = users.filter(isReachable);
    const pageSelected = reachableOnPage.length > 0 && reachableOnPage.every((u) => selectedIds.has(u.id));
    const toggleUser = (id: string) => setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else if (next.size < ACCOUNT_MAX_RECIPIENTS) next.add(id);
        return next;
    });
    const selectPage = () => setSelectedIds((prev) => {
        const next = new Set(prev);
        reachableOnPage.forEach((u) => { if (next.size < ACCOUNT_MAX_RECIPIENTS) next.add(u.id); });
        return next;
    });
    const deselectPage = () => setSelectedIds((prev) => {
        const next = new Set(prev);
        users.forEach((u) => next.delete(u.id));
        return next;
    });
    const clearSelection = () => setSelectedIds(new Set());
    const removeUnreachable = () => {
        if (!currentPreview?.unreachableIds.length) return;
        const drop = new Set(currentPreview.unreachableIds);
        setSelectedIds((prev) => new Set([...prev].filter((id) => !drop.has(id))));
    };

    const uploadAttachments = async (files: FileList | null) => {
        if (!files?.length) return;
        if (attachments.length + files.length > MAX_ATTACHMENTS) {
            setUploadError(l(`Не более ${MAX_ATTACHMENTS} вложений`, `At most ${MAX_ATTACHMENTS} attachments`, `Ne vairāk kā ${MAX_ATTACHMENTS} pielikumi`));
            return;
        }
        setUploading(true);
        setUploadError('');
        try {
            const uploaded: UploadedAttachment[] = [];
            for (const file of Array.from(files)) {
                const form = new FormData();
                form.set('file', file);
                form.set('kind', 'attachment');
                const response = await fetch('/api/admin/notifications/assets', { method: 'POST', body: form });
                const data = await response.json().catch(() => ({})) as UploadedAttachment & { error?: string };
                if (!response.ok) {
                    throw new Error(data.error === 'file_too_large'
                        ? l('Файл больше 10 МБ', 'The file exceeds 10 MB', 'Fails pārsniedz 10 MB')
                        : data.error === 'unsupported_file_type'
                          ? l('Допустимы PDF и изображения', 'Only PDF and images are allowed', 'Atļauti tikai PDF un attēli')
                          : l('Не удалось загрузить файл', 'The file could not be uploaded', 'Failu neizdevās augšupielādēt'));
                }
                uploaded.push(data);
            }
            setAttachments((current) => [...current, ...uploaded]);
        } catch (error) {
            setUploadError(error instanceof Error ? error.message : 'upload_failed');
        } finally {
            setUploading(false);
        }
    };
    const removeAttachment = (path: string) => setAttachments((items) => items.filter((item) => item.path !== path));

    const sendsEmail = channelSendsEmail(channel);
    const createsCard = channelCreatesCard(channel);
    const nothingDelivered = currentPreview !== null && currentPreview.app === 0 && currentPreview.email === 0;
    const audienceHint: MailHint | null = nothingDelivered ? { error: 'channel_empty' }
        : currentPreview && !currentPreview.unsubscribeAvailable ? { error: 'unsubscribe_unavailable' }
        : audienceBlocker(selectedIds.size > 0, currentPreview
            ? { recipients: currentPreview.selected, overLimit: selectedIds.size > ACCOUNT_MAX_RECIPIENTS }
            : previewFailed ? 'failed' : 'counting');
    /** Why the send button is not available; `confirmed`: the service notification's own checkbox. */
    const blockersFor = (confirmed: boolean): MailHint[] => mailingBlockers({
        content: contentProblems({ channel, letter: draft.problems, card, attachments: attachments.length }), audience: audienceHint, uploading, confirmed,
    });
    const blockers = blockersFor(true);
    const checkHistory = needsHistoryCheck(sendError?.hint.error);
    const canSend = !sending && !checkHistory && blockers.length === 0;

    // Unsent account content: the card and attachments (the letter is the draft's own).
    const key = useMemo(() => JSON.stringify([card, attachments.map((a) => a.path)]), [card, attachments]);
    const dirty = (cardHasContent(card) || attachments.length > 0) && key !== sentKey;
    const inputKey = `${draft.key}|${key}|${channel}|${[...selectedIds].sort().join(',')}`;
    const shownError = sendError && (checkHistory || sendError.key === inputKey) ? sendError.hint : null;

    const send = async () => {
        if (sendingRef.current || checkHistory) return;
        if (blockers.length) return;
        sendingRef.current = true;
        setSending(true);
        setResult(null);
        setSendError(null);
        let requested = false;
        try {
            // With a draft, the form is saved first and the route sends that saved revision.
            const ref = draftSend ? await draftSend.prepare() : null;
            if (ref && !ref.ok) {
                setSendError({ key: inputKey, hint: needsHistoryCheck(ref.hint.error) ? { error: 'draft_not_saved' } : ref.hint });
                return;
            }
            const body = JSON.stringify(ref ? { draftId: ref.draftId, draftRevision: ref.draftRevision } : accountSendBody({
                userIds: [...selectedIds].sort(), type, channel, subject: draft.subject, doc: draft.docForSend, card, attachments,
            }));
            let res: Response;
            try {
                requested = true;
                res = await fetch('/api/admin/notifications/send', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': campaignKey(body) },
                    body,
                });
            } catch (error) {
                if (draftSend) await draftSend.settle('network');
                throw error;
            }
            const data = await res.json().catch(() => ({})) as Record<string, unknown>;
            if (draftSend) await draftSend.settle({ status: res.status, data });
            if (!res.ok || data.ok !== true) {
                setSendError({ key: inputKey, hint: {
                    error: typeof data.error === 'string' ? data.error : 'server_error',
                    path: typeof data.path === 'string' ? data.path : undefined,
                    reason: typeof data.reason === 'string' ? data.reason : undefined,
                    max: typeof data.max === 'number' ? data.max : undefined,
                } });
                return;
            }
            setResult(data as AccountSendResult);
            setSentKey(key);
            if (sendsEmail) draft.markSent();
        } catch {
            setSendError({ key: inputKey, hint: { error: requested ? 'network' : 'draft_not_saved' } });
        } finally {
            sendingRef.current = false;
            setSending(false);
            setVersion((v) => v + 1);
        }
    };

    return {
        type, users, usersLoading, search, setSearch, filter, setFilter, page, setPage, total, pageSize: PAGE_SIZE,
        selectedIds, toggleUser, selectPage, deselectPage, pageSelected, clearSelection, removeUnreachable, planFor,
        preview: currentPreview, previewFailed, retryPreview,
        channel, setChannel, sendsEmail, createsCard,
        card, setCard, fillCardFromLetter,
        attachments, uploading, uploadError, uploadAttachments, removeAttachment,
        blockers, blockersFor, canSend, dirty, sending, result, sendError: shownError, send,
    };
}

export type AccountSendState = ReturnType<typeof useAccountSendState>;

export function useAccountSend(options: AccountSendOptions): AccountSendState {
    return useAccountSendState(options);
}
