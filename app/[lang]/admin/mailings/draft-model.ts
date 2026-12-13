/**
 * Drafts in the mailing form (stage 4b): what the form saves (the MailDraftContent snapshot), what
 * counts as worth saving, how an opened draft presets the form, and the status texts shared with
 * the «Черновики» tab. Pure: safe in client bundles and unit-tested.
 */
import type { MailDocument } from '@/lib/mailings/document';
import { SAVED_MAIL_LIMITS, type MailDraftAudience, type MailDraftContent, type MailDraftStatus, type MailScenario } from '@/lib/mailings/saved-mail';
import type { NotificationChannelChoice, NotificationType } from '@/lib/notification-eligibility';
import { SENDING_STALE_MS } from '@/lib/mailings/draft-send-model';
import { draftHasContent } from './editor/mail-editor-model';
import { cardHasContent, type AccountCard, type UploadedAttachment } from './account-send-model';
import {
    BROADCAST_AUDIENCES, MAILING_SEGMENTS, PROMO_FILTERS, SERVICE_FILTERS, SERVICE_TYPES,
    type MailingStart, type MarketingAudienceChoice, type MarketingSegmentChoice, type NotificationFilter,
} from './mailing-model';

/** A draft opened by `?draft=<id>`, as the page hands it to the form. */
export type OpenedDraft = {
    id: string
    name: string
    scenario: MailScenario
    status: MailDraftStatus
    revision: number
    content: MailDraftContent
    updatedAt: string
    updatedByName: string
    sentAt: string | null
    sendResult: unknown
};

/**
 * A new mailing started from a template (stage 4c, `?template=<id>`): the form opens with an
 * independent copy of the template's content and no audience; the first save creates the draft.
 */
export type DraftSeed = {
    scenario: MailScenario
    /** The draft's starting name: the template's name. */
    name: string
    content: MailDraftContent
};

/** One draft of the «Черновики» list (GET /api/admin/mailings/drafts). */
export type DraftListItem = {
    id: string
    name: string
    scenario: MailScenario
    status: MailDraftStatus
    revision: number
    createdByName: string
    updatedByName: string
    createdAt: string
    updatedAt: string
    sentAt: string | null
};

type FormContent = {
    subject: string
    doc: MailDocument
    type: NotificationType
    channel: NotificationChannelChoice
    card: AccountCard
    attachments: UploadedAttachment[]
};

/** The marketing form as a draft: only the fields of the chosen audience are kept (none chosen: null). */
export function marketingDraftContent(form: FormContent & {
    audience: MarketingAudienceChoice | null
    segment: MarketingSegmentChoice
    emails: string[]
    userIds: string[]
    filter: NotificationFilter
}): MailDraftContent {
    const audience: MailDraftAudience | null = form.audience === null
        ? null
        : form.audience === 'accounts'
          ? { kind: 'accounts', userIds: [...form.userIds].sort(), filter: form.filter }
          : form.audience === 'manual'
            ? { kind: 'manual', emails: [...form.emails].sort() }
            : form.audience === 'segment'
              ? { kind: 'segment', segment: form.segment }
              : { kind: form.audience };
    return baseContent(form, audience);
}

/** The service notification form as a draft. */
export function serviceDraftContent(form: FormContent & { userIds: string[]; filter: NotificationFilter }): MailDraftContent {
    return baseContent(form, { kind: 'accounts', userIds: [...form.userIds].sort(), filter: form.filter });
}

function baseContent(form: FormContent, audience: MailDraftAudience | null): MailDraftContent {
    return {
        version: 1,
        subject: form.subject,
        document: form.doc as MailDraftContent['document'],
        type: form.type,
        channel: form.channel,
        audience,
        card: form.card,
        attachments: form.attachments.map(({ path, name, size, mimeType }) => ({ path, name, size, mimeType })),
    };
}

/**
 * Worth a draft: a subject, text, a card, an attachment or picked recipients (plan «Автосохранение»).
 * Choosing an audience, a channel or a filter alone is not: an empty form creates no draft.
 */
export function draftMeaningful(content: MailDraftContent, name = ''): boolean {
    if (name.trim()) return true;
    if (draftHasContent(content.subject, content.document as MailDocument)) return true;
    if (cardHasContent(content.card) || content.attachments.length > 0) return true;
    return (content.audience?.emails?.length ?? 0) > 0 || (content.audience?.userIds?.length ?? 0) > 0;
}

/** The form's presets from an opened draft (its scenario, audience, type and list filter). */
export function startFromDraft(start: MailingStart, draft: Pick<OpenedDraft, 'scenario' | 'content'>): MailingStart {
    const audience = draft.content.audience;
    const filter = audience?.filter;
    const kind = audience?.kind;
    return {
        ...start,
        scenario: draft.scenario,
        audience: kind && (kind === 'accounts' || BROADCAST_AUDIENCES.includes(kind)) ? kind : start.audience,
        segment: audience?.segment && audience.segment !== 'all' && MAILING_SEGMENTS.includes(audience.segment) ? audience.segment : 'all',
        type: SERVICE_TYPES.find((type) => type === draft.content.type) ?? start.type,
        serviceFilter: SERVICE_FILTERS.find((value) => value === filter) ?? 'all',
        promoFilter: PROMO_FILTERS.find((value) => value === filter) ?? 'all',
    };
}

/**
 * A draft `sending` this long without finishing: the send may still run or its process may have
 * stopped — the server cannot tell yet (stage 5). It stays `sending` (never resent, never turned
 * back into a draft); the interface only explains it and allows a copy without recipients.
 */
export function sendingLooksStale(status: string, updatedAt: string | null, now = Date.now()): boolean {
    return status === 'sending' && !!updatedAt && now - new Date(updatedAt).getTime() > SENDING_STALE_MS;
}

type Translate = (ru: string, en: string, lv: string) => string;

export function draftStatusLabel(status: string, l: Translate, stale = false): string {
    switch (status) {
        case 'draft': return l('Черновик', 'Draft', 'Melnraksts');
        case 'scheduled': return l('?????????????', 'Scheduled', 'Iepl?nota');
        case 'finished': return l('?????????', 'Finished', 'Pabeigta');
        case 'sending': return stale
            ? l('Отправка не подтверждена', 'Sending not confirmed', 'Sūtīšana nav apstiprināta')
            : l('Отправляется', 'Sending', 'Tiek sūtīts');
        case 'sent': return l('Отправлено', 'Sent', 'Nosūtīts');
        case 'partial': return l('Отправлено частично', 'Partly sent', 'Nosūtīts daļēji');
        case 'unknown': return l('Результат неизвестен', 'Result unknown', 'Rezultāts nav zināms');
        default: return status;
    }
}

/** What a read-only draft's status means for the administrator. */
export function draftStatusHint(status: string, l: Translate, stale = false): string {
    switch (status) {
        case 'scheduled': return l('????????? ????? ????????? ?? ??????? ?????????????????.', 'Manage the mailing in the Scheduled tab.', 'P?rvaldiet izs?tni ciln? ?Iepl?not?s?.');
        case 'finished': return l('?????????? ???????? ? ???????.', 'Results are available in history.', 'Rezult?ti ir pieejami v?stur?.');
        case 'sending': return stale
            ? l(
                'Отправка может ещё идти. Часть сообщений могла уйти. Проверьте историю. Если по ней непонятно, завершилась ли отправка, обратитесь к ответственному администратору.',
                'Sending may still be in progress. Some messages may have gone out. Check history. If you cannot tell whether it finished, ask the administrator responsible for mailings.',
                'Sūtīšana vēl var turpināties. Daļa ziņu varēja tikt nosūtīta. Pārbaudiet vēsturi. Ja nav skaidrs, vai sūtīšana pabeigta, sazinieties ar atbildīgo administratoru.'
            )
            : l('Рассылка отправляется. Изменить её нельзя.', 'The mailing is being sent. It cannot be changed.', 'Izsūtne tiek sūtīta. To nevar mainīt.');
        case 'sent': return l('Отправка завершена. Итог по письмам и личному кабинету доступен в истории.', 'Sending is complete. See email and customer account results in history.', 'Sūtīšana pabeigta. Vēstuļu un klientu kontu rezultātus skatiet vēsturē.');
        case 'partial': return l(
            'Отправлена только часть сообщений. Проверьте в истории, какие сообщения точно не ушли.',
            'Only some messages went out. Check history for messages that definitely were not sent.',
            'Nosūtīta tikai daļa ziņu. Pārbaudiet vēsturē, kuras ziņas noteikti netika nosūtītas.'
        );
        case 'unknown': return l(
            'Часть писем могла уйти. Найдите рассылку в истории и проверьте результаты перед любым повтором.',
            'Some emails may have gone out. Find this mailing in history and check the results before sending anything again.',
            'Daļa vēstuļu varēja tikt nosūtīta. Atrodiet izsūtni vēsturē un pārbaudiet rezultātus pirms atkārtotas sūtīšanas.'
        );
        default: return '';
    }
}

export function copyAudienceHint(hasAudience: boolean, l: Translate): string {
    return hasAudience ? l(
        'Аудитория перенесена в копию. Перед отправкой проверьте получателей и каналы.',
        'The audience was copied. Review the recipients and channels before sending.',
        'Auditorija ir pārnesta uz kopiju. Pirms sūtīšanas pārbaudiet saņēmējus un kanālus.',
    ) : l(
        'В копии нет получателей. Выберите аудиторию и проверьте каналы перед отправкой.',
        'This copy has no recipients. Choose an audience and review the channels before sending.',
        'Kopijā nav saņēmēju. Pirms sūtīšanas izvēlieties auditoriju un pārbaudiet kanālus.',
    );
}

/**
 * A comparison key of a draft's name and content that ignores object key order: the database
 * (jsonb) returns keys in its own order, and an opened draft must compare equal to the same form.
 */
export function draftKey(name: string, content: unknown): string {
    const canonical = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(canonical);
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort()
                .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
                .map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
        }
        return value;
    };
    return JSON.stringify([name.trim(), canonical(content)]);
}

/** «Копия — <name>», within the name limit (drafts and templates). */
export function copyDraftName(name: string, l: Translate): string {
    const base = name.trim() || l('Без названия', 'Untitled', 'Bez nosaukuma');
    return `${l('Копия', 'Copy', 'Kopija')} — ${base}`.slice(0, SAVED_MAIL_LIMITS.name);
}

/** The name shown for a draft without one. */
export const draftDisplayName = (name: string, l: Translate): string => name.trim() || l('Без названия', 'Untitled', 'Bez nosaukuma');
