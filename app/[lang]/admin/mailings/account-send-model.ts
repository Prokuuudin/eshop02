/**
 * Pure model of a send to clients with an account (/api/admin/notifications/send): the marketing
 * audience «клиенты с аккаунтом» (type promo) and «Служебное уведомление» (info/success/warning).
 * The email is a MailDocument (the shared editor), the account card is plain text of its own
 * (Р5); the server plans every recipient again and stays authoritative.
 */
import { isMailLink, type MailDocument, type MailInline } from '@/lib/mailings/document';
import { isBroadcastBannerName } from '@/lib/broadcast-banner';
import type { NotificationChannelChoice, NotificationType } from '@/lib/notification-eligibility';
import { validateForSend, type MailHint } from './editor/mail-editor-model';

export const ACCOUNT_MAX_RECIPIENTS = 500;
export const CARD_TITLE_MAX = 150;
export const CARD_MESSAGE_MAX = 5000;
export const MAX_ATTACHMENTS = 3;

/** The account card: what the client sees under «Уведомления» in the personal account. */
export type AccountCard = { title: string; message: string; link: string; image: string };
export const emptyAccountCard = (): AccountCard => ({ title: '', message: '', link: '', image: '' });
export type UploadedAttachment = { path: string; name: string; size: number; mimeType: string };

/** The channel choice only narrows each client's own settings; these say what the form must hold. */
export const channelSendsEmail = (channel: NotificationChannelChoice): boolean => channel !== 'app';
export const channelCreatesCard = (channel: NotificationChannelChoice): boolean => channel !== 'email';

/** Same rule as the route: a path inside the shop, not `//host`, no control characters. */
export const isInternalPath = (value: string): boolean => /^\/(?!\/)/u.test(value) && !/[\u0000-\u001f\u007f]/u.test(value);

const VARIABLES = /\{(?:first_name|last_name|email)\}/gu;
/** The account card is not personalised (Р5): a variable there would reach the client as written. */
export const hasMailVariables = (text: string): boolean => new RegExp(VARIABLES.source, 'u').test(text);

/** Text without the personalisation variables and the punctuation they leave behind. */
export function stripMailVariables(text: string): string {
    return text
        .replace(VARIABLES, '')
        .replace(/[ \t]{2,}/gu, ' ')
        .replace(/[ \t]+([,.!?;:])/gu, '$1')
        .replace(/,([!?.])/gu, '$1')
        .replace(/^[ \t,]+/gmu, '')
        .replace(/[ \t]+$/gmu, '')
        .trim();
}

const inlineText = (list: MailInline[]): string => list.map((item) => item.text).join('');

/** The letter's text as plain text: paragraphs and headings, list items; no links, images or buttons. */
export function letterPlainText(doc: MailDocument): string {
    return doc.blocks.flatMap((block) => block.type !== 'text' ? [] : block.content.map((node) => node.type === 'list'
        ? node.items.map((item, i) => `${node.ordered ? `${i + 1}.` : '-'} ${inlineText(item)}`).join('\n')
        : inlineText(node.children)))
        .map((part) => part.trim())
        .filter(Boolean)
        .join('\n\n');
}

/** Images of the letter that may also be shown on the card (uploaded mailing images only). */
export function letterImages(doc: MailDocument): { asset: string; alt: string }[] {
    const seen = new Set<string>();
    return doc.blocks.flatMap((b) => {
        if (b.type !== 'image' || !isBroadcastBannerName(b.asset) || seen.has(b.asset)) return [];
        seen.add(b.asset);
        return [{ asset: b.asset, alt: b.alt }];
    });
}

/** The first shop path the letter links to: a button first, then a link in the text or on an image. */
function letterInternalLink(doc: MailDocument): string {
    const ok = (link: string | undefined): link is string => !!link && isMailLink(link) && isInternalPath(link);
    for (const b of doc.blocks) if (b.type === 'button' && ok(b.link)) return b.link;
    for (const b of doc.blocks) {
        if (b.type === 'image' && ok(b.link)) return b.link;
        if (b.type !== 'text') continue;
        for (const node of b.content) {
            const inlines = node.type === 'list' ? node.items.flat() : node.children;
            const found = inlines.find((item) => ok(item.link));
            if (found?.link) return found.link;
        }
    }
    return '';
}

/**
 * «Заполнить из письма»: the card from the letter — subject as the title, the text without
 * formatting, the first shop link and the first image. Variables are removed (the card is the
 * same for everyone); limits are not cut silently, the form shows them.
 */
export function cardFromLetter(subject: string, doc: MailDocument): AccountCard {
    return {
        title: stripMailVariables(subject),
        message: stripMailVariables(letterPlainText(doc)),
        link: letterInternalLink(doc),
        image: letterImages(doc)[0]?.asset ?? '',
    };
}

export const cardHasContent = (card: AccountCard): boolean =>
    !!(card.title.trim() || card.message.trim() || card.link.trim() || card.image);

export function validateAccountCard(card: AccountCard): MailHint | null {
    const title = card.title.trim();
    const message = card.message.trim();
    const link = card.link.trim();
    if (!title) return { error: 'title_required' };
    if (title.length > CARD_TITLE_MAX) return { error: 'title_too_long', max: CARD_TITLE_MAX };
    if (!message) return { error: 'message_required' };
    if (message.length > CARD_MESSAGE_MAX) return { error: 'message_too_long', max: CARD_MESSAGE_MAX };
    if (hasMailVariables(title) || hasMailVariables(message)) return { error: 'card_variables' };
    if (link && !isInternalPath(link)) return { error: 'invalid_link' };
    if (card.image && !isBroadcastBannerName(card.image)) return { error: 'invalid_app_image' };
    return null;
}

export type AccountSendInput = {
    userIds: string[];
    type: NotificationType;
    channel: NotificationChannelChoice;
    subject: string;
    doc: MailDocument;
    card: AccountCard;
    attachments: UploadedAttachment[];
};

/** What blocks the send before the server is asked: recipients, the letter and/or the card. */
export function validateAccountSend(input: Omit<AccountSendInput, 'userIds' | 'type'> & { recipients: number }): MailHint | null {
    if (input.recipients === 0) return { error: 'no_recipients' };
    if (input.recipients > ACCOUNT_MAX_RECIPIENTS) return { error: 'too_many_recipients', max: ACCOUNT_MAX_RECIPIENTS };
    if (channelSendsEmail(input.channel)) {
        const letter = validateForSend(input.subject, input.doc);
        if (letter) return letter;
    }
    if (channelCreatesCard(input.channel)) {
        const card = validateAccountCard(input.card);
        if (card) return card;
    }
    if (input.attachments.length > MAX_ATTACHMENTS) return { error: 'invalid_attachments', max: MAX_ATTACHMENTS };
    return null;
}

/**
 * The request body (fields added in stage 3, the old ones still accepted by the route): `email`
 * only when the channel sends email, `app` only when it creates a card. `title` is required by the
 * route (audit and the default subject): the card title, or the subject for email only.
 */
export function accountSendBody(input: AccountSendInput): Record<string, unknown> {
    const sendsEmail = channelSendsEmail(input.channel);
    const createsCard = channelCreatesCard(input.channel);
    const link = input.card.link.trim();
    const app = createsCard ? {
        title: input.card.title.trim(),
        message: input.card.message.trim(),
        ...(link ? { link } : {}),
        ...(input.card.image ? { image: input.card.image } : {}),
    } : null;
    return {
        userIds: input.userIds,
        type: input.type,
        channel: input.channel,
        title: app ? app.title : input.subject.trim(),
        ...(sendsEmail ? { email: { subject: input.subject.trim(), content: input.doc } } : {}),
        ...(app ? { app } : {}),
        attachments: input.attachments.map(({ path, name }) => ({ path, name })),
    };
}
