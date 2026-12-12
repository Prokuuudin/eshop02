/**
 * Drafts in the mailing form (stage 4b): what the form saves (the MailDraftContent snapshot), what
 * counts as worth saving, how an opened draft presets the form, and the status texts shared with
 * the «Черновики» tab. Pure: safe in client bundles and unit-tested.
 */
import type { MailDocument } from '@/lib/mailings/document';
import type { MailDraftAudience, MailDraftContent, MailDraftStatus, MailScenario } from '@/lib/mailings/saved-mail';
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

/** The marketing form as a draft: only the fields of the chosen audience are kept. */
export function marketingDraftContent(form: FormContent & {
    audience: MarketingAudienceChoice
    segment: MarketingSegmentChoice
    emails: string[]
    userIds: string[]
    filter: NotificationFilter
}): MailDraftContent {
    const audience: MailDraftAudience = form.audience === 'accounts'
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

function baseContent(form: FormContent, audience: MailDraftAudience): MailDraftContent {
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
export function startFromDraft(start: MailingStart, draft: OpenedDraft): MailingStart {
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

/** A draft left `sending` this long probably lost its process: shown as «результат неизвестен». */
export function sendingLooksStale(status: string, updatedAt: string | null, now = Date.now()): boolean {
    return status === 'sending' && !!updatedAt && now - new Date(updatedAt).getTime() > SENDING_STALE_MS;
}

type Translate = (ru: string, en: string, lv: string) => string;

export function draftStatusLabel(status: string, l: Translate, stale = false): string {
    switch (status) {
        case 'draft': return l('Черновик', 'Draft', 'Melnraksts');
        case 'sending': return stale
            ? l('Результат неизвестен (отправка прервана)', 'Result unknown (sending stopped)', 'Rezultāts nav zināms (sūtīšana pārtraukta)')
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
        case 'sending': return stale
            ? l(
                'Отправка не завершилась: часть сообщений могла уйти. Автоматического повтора нет. Чтобы отправить снова, создайте копию — получатели в копии не сохраняются, выберите их заново.',
                'The send did not finish: some messages may have gone out. There is no automatic retry. To send again, make a copy — the copy keeps no recipients, choose them again.',
                'Sūtīšana netika pabeigta: daļa ziņu varēja tikt nosūtīta. Automātiskas atkārtošanas nav. Lai sūtītu vēlreiz, izveidojiet kopiju — kopijā saņēmēji netiek saglabāti, izvēlieties tos no jauna.'
            )
            : l('Рассылка отправляется. Изменить её нельзя.', 'The mailing is being sent. It cannot be changed.', 'Izsūtne tiek sūtīta. To nevar mainīt.');
        case 'sent': return l('Рассылка отправлена. Её можно только посмотреть, скопировать или удалить.', 'The mailing has been sent. It can only be viewed, copied or deleted.', 'Izsūtne ir nosūtīta. To var tikai apskatīt, kopēt vai dzēst.');
        case 'partial': return l(
            'Часть получателей не получила сообщение (или результат по ним неизвестен). Автоматического повтора нет. Для повтора создайте копию и выберите получателей заново.',
            'Some recipients did not get the message (or their result is unknown). There is no automatic retry. To retry, make a copy and choose the recipients again.',
            'Daļa saņēmēju ziņu nesaņēma (vai rezultāts nav zināms). Automātiskas atkārtošanas nav. Lai atkārtotu, izveidojiet kopiju un izvēlieties saņēmējus no jauna.'
        );
        case 'unknown': return l(
            'Почтовый сервер не подтвердил доставку: сообщения могли уйти, а могли и нет. Автоматического повтора нет. Для повтора создайте копию и выберите получателей заново.',
            'The mail server did not confirm delivery: the messages may or may not have gone out. There is no automatic retry. To retry, make a copy and choose the recipients again.',
            'Pasta serveris neapstiprināja piegādi: ziņas varēja tikt vai netikt nosūtītas. Automātiskas atkārtošanas nav. Lai atkārtotu, izveidojiet kopiju un izvēlieties saņēmējus no jauna.'
        );
        default: return '';
    }
}

/**
 * A comparison key of a draft's name and content that ignores object key order: the database
 * (jsonb) returns keys in its own order, and an opened draft must compare equal to the same form.
 */
export function draftKey(name: string, content: MailDraftContent): string {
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

/** The name shown for a draft without one. */
export const draftDisplayName = (name: string, l: Translate): string => name.trim() || l('Без названия', 'Untitled', 'Bez nosaukuma');
