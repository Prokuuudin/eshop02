/**
 * Mailing templates in the interface (stage 4c, docs/tasks/email-marketing.md «Шаблоны»): what the
 * template editor saves, what counts as worth saving, labels and messages. A template holds the
 * subject, the letter (with its preheader), the message type and the account card — never
 * recipients, a channel or attachments. Pure: safe in client bundles and unit-tested.
 */
import type { MailDocument } from '@/lib/mailings/document';
import { NOTIFICATION_ACCENT } from '@/lib/mailings/render-email';
import type { MailTemplateContent, MailTemplateKind } from '@/lib/mailings/saved-mail';
import type { NotificationType } from '@/lib/notification-eligibility';
import { draftHasContent, mailErrorMessage, type MailHint } from './editor/mail-editor-model';
import { cardHasContent, emptyAccountCard, type AccountCard } from './account-send-model';
import { emptyMailDocument } from './editor/mail-editor-model';

type Translate = (ru: string, en: string, lv: string) => string;

/** A template opened in the editor (`/admin/mailings/templates/<id>`), as the page hands it over. */
export type OpenedTemplate = {
    id: string
    name: string
    kind: MailTemplateKind
    revision: number
    content: MailTemplateContent
    createdByName: string
    updatedByName: string
    createdAt: string
    updatedAt: string
};

/** One template of the «Шаблоны» list (GET /api/admin/mailings/templates). */
export type TemplateListItem = Omit<OpenedTemplate, 'content'>;

/** The editor's fields as template content. */
export function templateContent(form: { subject: string; doc: MailDocument; type: NotificationType; card: AccountCard }): MailTemplateContent {
    return {
        version: 1,
        subject: form.subject,
        document: form.doc as MailTemplateContent['document'],
        type: form.type,
        card: form.card,
    };
}

/** An empty template of a kind (a new one): marketing is promo, service starts as info. */
export function emptyTemplateContent(kind: MailTemplateKind): MailTemplateContent {
    return templateContent({ subject: '', doc: emptyMailDocument(), type: kind === 'marketing' ? 'promo' : 'info', card: emptyAccountCard() });
}

/** Worth saving: a name, a subject or text, or a card. An empty new template creates nothing. */
export function templateMeaningful(content: MailTemplateContent, name = ''): boolean {
    return !!name.trim() || draftHasContent(content.subject, content.document as MailDocument) || cardHasContent(content.card);
}

/** How the letter of a template is rendered in the preview: as the send would render it. */
export function templatePreviewOptions(kind: MailTemplateKind, type: NotificationType): { accent?: string; unsubscribe: boolean } {
    return kind === 'marketing' ? { unsubscribe: true } : { accent: NOTIFICATION_ACCENT[type], unsubscribe: false };
}

export function templateKindLabel(kind: string, type: string, l: Translate): string {
    if (kind === 'marketing') return l('Рекламный', 'Marketing', 'Reklāmas');
    const typeLabel = type === 'warning'
        ? l('важно', 'important', 'svarīgi')
        : type === 'success' ? l('успешно', 'completed', 'izpildīts') : l('информация', 'information', 'informācija');
    return `${l('Служебный', 'Service', 'Servisa')} · ${typeLabel}`;
}

/** A refusal of a template request in the template's own words; letter problems as the editor says them. */
export function templateErrorMessage(hint: MailHint, l: Translate): string {
    switch (hint.error) {
        case 'template_conflict': return l(
            'Шаблон уже изменён в другой вкладке или другим администратором. Обновите список и повторите.',
            'The template was already changed in another tab or by another administrator. Refresh the list and try again.',
            'Veidne jau ir mainīta citā cilnē vai cita administratora. Atjaunojiet sarakstu un mēģiniet vēlreiz.'
        );
        case 'not_found': return l('Шаблон уже удалён.', 'The template was already deleted.', 'Veidne jau ir dzēsta.');
        case 'forbidden': return l('Нет прав изменять служебные шаблоны.', 'You have no permission to change service templates.', 'Jums nav tiesību mainīt servisa veidnes.');
        case 'invalid_name': return l(`Название — до 120 символов, без служебных знаков.`, 'The name is up to 120 characters, without control characters.', 'Nosaukums — līdz 120 rakstzīmēm, bez vadības rakstzīmēm.');
        case 'invalid_content': return l('Шаблон не сохранён: проверьте содержимое письма и карточки.', 'The template is not saved: check the letter and the card.', 'Veidne nav saglabāta: pārbaudiet vēstules un kartītes saturu.');
        case 'content_too_large': return l('Шаблон слишком большой для сохранения. Сократите текст.', 'The template is too large to save. Shorten the text.', 'Veidne ir pārāk liela saglabāšanai. Saīsiniet tekstu.');
        case 'network':
        case 'internal_error': return l('Не удалось сохранить: нет связи с сервером.', 'Could not save: no connection to the server.', 'Neizdevās saglabāt: nav savienojuma ar serveri.');
        default: return mailErrorMessage(hint, l);
    }
}
