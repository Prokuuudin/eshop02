/**
 * Pure model of the mailing editor (stage 3b): block operations, the conversion between Tiptap's
 * JSON (used only while editing text) and MailDocument text nodes, and error messages. The
 * MailDocument is the only content that leaves the editor; Tiptap's HTML is never used.
 */
import {
    MAIL_LIMITS, applyDocumentVars, documentHasText, isMailLink, mailDocumentProblems,
    type MailBlock, type MailDocument, type MailInline, type MailTextNode,
} from '@/lib/mailings/document';
import { renderMailDocument } from '@/lib/mailings/render-document';
import { isBroadcastBannerName } from '@/lib/broadcast-banner';

export type MailBlockType = MailBlock['type'];
export const MAIL_VARIABLES = ['{first_name}', '{last_name}', '{email}'] as const;

/** Tiptap / ProseMirror JSON as produced by the configured editor (a subset is expected). */
export type TiptapNode = {
    type?: string;
    attrs?: Record<string, unknown>;
    content?: TiptapNode[];
    marks?: { type: string; attrs?: Record<string, unknown> }[];
    text?: string;
};

export function newBlockId(): string {
    return `b${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

/** `alt`: the description a new image block gets (see subjectAlt). */
export function newBlock(type: MailBlockType, id = newBlockId(), alt = ''): MailBlock {
    if (type === 'text') return { id, type, content: [{ type: 'paragraph', children: [] }] };
    if (type === 'image') return { id, type, asset: '', alt };
    if (type === 'button') return { id, type, label: '', link: '', align: 'center' };
    return { id, type };
}

export const emptyMailDocument = (): MailDocument => ({ version: 1, blocks: [newBlock('text')] });

export function moveBlock(blocks: MailBlock[], from: number, to: number): MailBlock[] {
    if (from === to || from < 0 || to < 0 || from >= blocks.length || to >= blocks.length) return blocks;
    const next = [...blocks];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return next;
}

/**
 * Index of the block being dragged, read synchronously by the dragover/drop handlers. React state
 * is not enough: the first dragover can fire before the re-render after dragstart, and a drop
 * target that does not cancel dragover never receives the drop.
 */
export type BlockDrag = {
    start(index: number): void;
    /** True while a block is dragged: the handler must call preventDefault to allow the drop. */
    over(): boolean;
    /** The move to apply, or null without an active drag; ends the drag. */
    drop(to: number): { from: number; to: number } | null;
    /** dragend: after a drop or a cancelled drag (Escape, released outside). */
    end(): void;
};

export function createBlockDrag(): BlockDrag {
    let index: number | null = null;
    return {
        start(next) { index = next; },
        over() { return index !== null; },
        drop(to) {
            if (index === null) return null;
            const from = index;
            index = null;
            return { from, to };
        },
        end() { index = null; },
    };
}

export function duplicateBlock(blocks: MailBlock[], index: number, id = newBlockId()): MailBlock[] {
    if (!blocks[index]) return blocks;
    const copy = { ...structuredClone(blocks[index]), id };
    return [...blocks.slice(0, index + 1), copy, ...blocks.slice(index + 1)];
}

export const removeBlock = (blocks: MailBlock[], index: number): MailBlock[] => blocks.filter((_, i) => i !== index);

export function insertBlock(blocks: MailBlock[], type: MailBlockType, index = blocks.length, id = newBlockId(), alt = ''): MailBlock[] {
    return [...blocks.slice(0, index), newBlock(type, id, alt), ...blocks.slice(index)];
}

// ── image descriptions from the subject ───────────────────────────────────────────────────────

/** The description an image gets by default: the email subject (empty while there is none). */
export function subjectAlt(subject: string): string {
    return subject.trim().slice(0, MAIL_LIMITS.alt);
}

/**
 * After the subject changes, image descriptions that still follow it take the new subject. One
 * follows while it equals the previous subject's description and was not edited by hand in this
 * editor (`edited`, block ids): a description written by the administrator, or cleared for a
 * decorative image, is kept. Saved letters need no marker: a description equal to their subject
 * follows it, any other is kept.
 */
export function followSubjectAlt(doc: MailDocument, previous: string, next: string, edited: ReadonlySet<string> = new Set()): MailDocument {
    const from = subjectAlt(previous);
    const to = subjectAlt(next);
    if (from === to) return doc;
    let changed = false;
    const blocks = doc.blocks.map((b): MailBlock => {
        if (b.type !== 'image' || b.alt !== from || edited.has(b.id)) return b;
        changed = true;
        return { ...b, alt: to };
    });
    return changed ? { ...doc, blocks } : doc;
}

/** What can still be added without exceeding the server limits. */
export function blockAllowance(blocks: MailBlock[]): Record<MailBlockType, boolean> {
    const room = blocks.length < MAIL_LIMITS.blocks;
    return {
        text: room,
        divider: room,
        image: room && blocks.filter((b) => b.type === 'image').length < MAIL_LIMITS.images,
        button: room && blocks.filter((b) => b.type === 'button').length < MAIL_LIMITS.buttons,
    };
}

// ── Tiptap JSON → text nodes ──────────────────────────────────────────────────────────────────

const sameMarks = (a: MailInline, b: MailInline): boolean =>
    a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.link === b.link;

/** Joins neighbours with the same formatting (fewer, longer runs; same text). */
function mergeInlines(list: MailInline[]): MailInline[] {
    const result: MailInline[] = [];
    for (const item of list) {
        const last = result[result.length - 1];
        if (last && sameMarks(last, item)) last.text += item.text;
        else result.push({ ...item });
    }
    return result;
}

function inlinesFrom(nodes: TiptapNode[] | undefined): MailInline[] {
    const result: MailInline[] = [];
    const push = (item: MailInline) => { result.push(item); };
    for (const node of nodes ?? []) {
        if (node.type === 'hardBreak') {
            push({ text: '\n' });
            continue;
        }
        if (node.type !== 'text' || !node.text) continue;
        const item: MailInline = { text: node.text };
        for (const mark of node.marks ?? []) {
            if (mark.type === 'bold') item.bold = true;
            if (mark.type === 'italic') item.italic = true;
            if (mark.type === 'underline') item.underline = true;
            // Only links the server accepts are kept; any other href (javascript:, http:, …) is dropped.
            if (mark.type === 'link' && typeof mark.attrs?.href === 'string' && isMailLink(mark.attrs.href)) item.link = mark.attrs.href;
        }
        push(item);
    }
    return mergeInlines(result);
}

/** Text of a list item: its paragraphs joined by line breaks; nested lists become further items. */
function listItems(list: TiptapNode, out: MailInline[][]): void {
    for (const item of list.content ?? []) {
        if (item.type !== 'listItem') continue;
        const own: MailInline[] = [];
        for (const child of item.content ?? []) {
            if (child.type === 'paragraph' || child.type === 'heading') {
                if (own.length) own.push({ text: '\n' });
                own.push(...inlinesFrom(child.content));
            }
        }
        out.push(mergeInlines(own));
        for (const child of item.content ?? []) {
            if (child.type === 'bulletList' || child.type === 'orderedList') listItems(child, out);
        }
    }
}

export function tiptapToTextNodes(doc: TiptapNode): MailTextNode[] {
    const nodes: MailTextNode[] = [];
    for (const node of doc.content ?? []) {
        if (node.type === 'paragraph') nodes.push({ type: 'paragraph', children: inlinesFrom(node.content) });
        else if (node.type === 'heading') nodes.push({ type: 'heading', level: node.attrs?.level === 2 ? 2 : 3, children: inlinesFrom(node.content) });
        else if (node.type === 'bulletList' || node.type === 'orderedList') {
            const items: MailInline[][] = [];
            listItems(node, items);
            if (items.length) nodes.push({ type: 'list', ordered: node.type === 'orderedList', items });
        }
    }
    return nodes.length ? nodes : [{ type: 'paragraph', children: [] }];
}

// ── text nodes → Tiptap JSON ──────────────────────────────────────────────────────────────────

function toTiptapText(inline: MailInline): TiptapNode[] {
    const marks = [
        ...(inline.bold ? [{ type: 'bold' }] : []),
        ...(inline.italic ? [{ type: 'italic' }] : []),
        ...(inline.underline ? [{ type: 'underline' }] : []),
        ...(inline.link ? [{ type: 'link', attrs: { href: inline.link } }] : []),
    ];
    return inline.text.split('\n').flatMap((part, index): TiptapNode[] => [
        ...(index > 0 ? [{ type: 'hardBreak' }] : []),
        ...(part ? [{ type: 'text', text: part, ...(marks.length ? { marks } : {}) }] : []),
    ]);
}

const tiptapInlines = (inlines: MailInline[]): TiptapNode[] => inlines.flatMap(toTiptapText);

export function textNodesToTiptap(nodes: MailTextNode[]): TiptapNode {
    return {
        type: 'doc',
        content: nodes.map((node): TiptapNode => {
            if (node.type === 'heading') return { type: 'heading', attrs: { level: node.level }, content: tiptapInlines(node.children) };
            if (node.type === 'list') {
                return {
                    type: node.ordered ? 'orderedList' : 'bulletList',
                    content: node.items.map((item) => ({ type: 'listItem', content: [{ type: 'paragraph', content: tiptapInlines(item) }] })),
                };
            }
            return { type: 'paragraph', content: tiptapInlines(node.children) };
        }),
    };
}

// ── counts and validation hints ───────────────────────────────────────────────────────────────

export function textNodesLength(nodes: MailTextNode[]): number {
    return nodes.reduce((sum, node) => sum + (node.type === 'list' ? node.items.flat() : node.children).reduce((s, i) => s + i.text.length, 0), 0);
}

export function documentTextLength(doc: MailDocument): number {
    return doc.blocks.reduce((sum, b) => sum + (b.type === 'text' ? textNodesLength(b.content) : 0), 0);
}

/** Something the administrator would lose: a subject, preheader, text or any block beyond the initial empty text. */
export function draftHasContent(subject: string, doc: MailDocument): boolean {
    if (subject.trim() || doc.preheader?.trim()) return true;
    return doc.blocks.length > 1 || doc.blocks.some((b) => b.type !== 'text' || textNodesLength(b.content) > 0);
}

/** A new document, or a change computed from the current one (so edits never apply to a stale copy). */
export type MailDocumentUpdate = MailDocument | ((current: MailDocument) => MailDocument);

/** A problem to show the administrator: a client-side hint or a server error response. */
export type MailHint = { error: string; path?: string; reason?: string; max?: number };

/**
 * Everything that keeps the letter from being sent, not only the first problem, in the order of
 * the form: the subject, the blocks, the text. The rules are the server's: the same strict schema,
 * and a text of spaces alone says nothing. Blocks left unfinished are reported, never dropped.
 */
export function letterProblems(subject: string, doc: MailDocument): MailHint[] {
    const problems: MailHint[] = [];
    if (!subject.trim()) problems.push({ error: 'subject_required' });
    else if (subject.trim().length > MAIL_LIMITS.subject) problems.push({ error: 'subject_too_long', max: MAIL_LIMITS.subject });
    problems.push(...mailDocumentProblems(doc));
    if (!documentHasText(doc)) problems.push({ error: 'body_required' });
    return problems;
}

/** Blocks (0-based) the problems point to, for highlighting in the editor. */
export function problemBlocks(problems: MailHint[]): number[] {
    return [...new Set(problems.map((problem) => errorBlockIndex(problem.path)).filter((index) => index !== null))];
}

// ── preview ───────────────────────────────────────────────────────────────────────────────────

/**
 * The letter as the preview shows it, rendered by the same renderer as the send with sample
 * personalisation. The draft is not validated yet, so what the send would refuse is left out
 * here instead of being rendered: images not chosen, links that are not https or a shop path.
 * Returns null while there is nothing to show.
 */
export function previewMailHtml(
    doc: MailDocument,
    vars: Record<string, string>,
    siteUrl: string,
    // As the send renders it: the type colour of a notification, and the unsubscribe footer of a
    // marketing letter (a service notification has none). Default: a broadcast.
    options: { accent?: string; unsubscribe?: boolean; assetSrc?: (name: string) => string } = {},
): string | null {
    const safeInlines = (list: MailInline[]): MailInline[] => list.map(({ link, ...rest }) => (link && isMailLink(link) ? { ...rest, link } : rest));
    const blocks = doc.blocks.flatMap((b): MailBlock[] => {
        if (b.type === 'image') {
            if (!isBroadcastBannerName(b.asset)) return [];
            const { link, ...rest } = b;
            return [link && isMailLink(link) ? { ...rest, link } : rest];
        }
        if (b.type === 'button') return [{ ...b, link: isMailLink(b.link) ? b.link : '#' }];
        if (b.type === 'text') {
            return [{ ...b, content: b.content.map((node) => node.type === 'list'
                ? { ...node, items: node.items.map(safeInlines) }
                : { ...node, children: safeInlines(node.children) }) }];
        }
        return [b];
    });
    const shown: MailDocument = { ...doc, blocks };
    if (!documentHasText(shown) && !blocks.some((b) => b.type === 'image')) return null;
    return renderMailDocument(applyDocumentVars(shown, vars), {
        siteUrl,
        assetSrc: options.assetSrc ?? ((asset) => `/api/media/${asset}`),
        unsubUrl: options.unsubscribe === false ? null : '#',
        accent: options.accent,
    }).html;
}

type Translate = (ru: string, en: string, lv: string) => string;

/** Block number (1-based) from an error path such as `blocks.3.alt`. */
export function errorBlockIndex(path: string | undefined): number | null {
    const match = /^blocks\.(\d+)/u.exec(path ?? '');
    return match ? Number(match[1]) : null;
}

/** A message an administrator understands, for a client hint or a server error response. */
export function mailErrorMessage(error: { error?: string; path?: string; reason?: string; max?: number }, l: Translate): string {
    const index = errorBlockIndex(error.path);
    const where = index === null ? '' : l(` (блок ${index + 1})`, ` (block ${index + 1})`, ` (${index + 1}. bloks)`);
    const field = error.path?.split('.').pop();
    switch (error.error) {
        case 'subject_required': return l('Введите тему письма.', 'Enter the email subject.', 'Ievadiet e-pasta tēmu.');
        case 'subject_too_long': return l(`Тема длиннее ${MAIL_LIMITS.subject} символов.`, `The subject is longer than ${MAIL_LIMITS.subject} characters.`, `Tēma ir garāka par ${MAIL_LIMITS.subject} rakstzīmēm.`);
        case 'body_required': return l('Добавьте текст письма: письмо только из изображений не отправляется.', 'Add some text: a letter of images only is not sent.', 'Pievienojiet tekstu: vēstule tikai no attēliem netiek sūtīta.');
        case 'document_too_large': return l('Письмо слишком большое (больше 64 КБ данных). Сократите текст или число блоков.', 'The letter is too large (over 64 KB of data). Shorten the text or remove blocks.', 'Vēstule ir pārāk liela (vairāk nekā 64 KB datu). Saīsiniet tekstu vai noņemiet blokus.');
        case 'rendered_too_large': return l('Готовое письмо больше 90 КБ (почтовые программы его обрежут). Сократите текст или число блоков.', 'The finished letter exceeds 90 KB (mail programs would cut it). Shorten the text or remove blocks.', 'Gatavā vēstule pārsniedz 90 KB (pasta programmas to apgrieztu). Saīsiniet tekstu vai noņemiet blokus.');
        case 'invalid_image_asset': return l('Одно из изображений недоступно. Выберите его заново из медиатеки.', 'One of the images is not available. Choose it again from the library.', 'Viens no attēliem nav pieejams. Izvēlieties to vēlreiz no bibliotēkas.');
        case 'banner_https_unavailable':
        case 'image_https_unavailable': return l('Изображения сейчас нельзя отправить: адрес сайта не https.', 'Images cannot be sent now: the site address is not https.', 'Attēlus pašlaik nevar nosūtīt: vietnes adrese nav https.');
        case 'unsubscribe_unavailable': return l('Отправка недоступна: не настроена ссылка отписки.', 'Sending is unavailable: the unsubscribe link is not configured.', 'Sūtīšana nav pieejama: nav iestatīta atteikšanās saite.');
        case 'audience_required': return l('Выберите получателей рассылки.', 'Choose the recipients of the mailing.', 'Izvēlieties izsūtnes saņēmējus.');
        case 'audience_counting': return l('Дождитесь подсчёта получателей.', 'Wait until the recipients are counted.', 'Uzgaidiet, līdz saņēmēji būs saskaitīti.');
        case 'audience_failed': return l('Не удалось подсчитать получателей. Повторите подсчёт.', 'The recipients could not be counted. Count again.', 'Neizdevās saskaitīt saņēmējus. Saskaitiet vēlreiz.');
        case 'attachments_uploading': return l('Дождитесь загрузки вложений.', 'Wait until the attachments are uploaded.', 'Uzgaidiet, līdz pielikumi būs augšupielādēti.');
        case 'template_conflict': return l('Шаблон уже изменён в другой вкладке или другим администратором. Выберите вариант в строке шаблона.', 'The template was already changed in another tab or by another administrator. Choose an option in the template line.', 'Veidne jau ir mainīta citā cilnē vai cita administratora. Izvēlieties iespēju veidnes rindā.');
        case 'no_recipients': return l('Нет получателей, которым можно отправить это письмо.', 'No recipient may receive this letter.', 'Nav saņēmēju, kuriem drīkst sūtīt šo vēstuli.');
        case 'too_many_recipients': return l(`Больше ${error.max ?? 500} получателей. Выберите более узкую аудиторию.`, `More than ${error.max ?? 500} recipients. Select a narrower audience.`, `Vairāk nekā ${error.max ?? 500} saņēmēju. Izvēlieties šaurāku auditoriju.`);
        // notifications/send: the account card and attachments.
        case 'title_required': return l('Введите заголовок для личного кабинета.', 'Enter the account title.', 'Ievadiet virsrakstu kontam.');
        case 'title_too_long': return l(`Заголовок для кабинета длиннее ${error.max ?? 150} символов.`, `The account title is longer than ${error.max ?? 150} characters.`, `Konta virsraksts ir garāks par ${error.max ?? 150} rakstzīmēm.`);
        case 'message_required': return l('Введите текст для личного кабинета.', 'Enter the account text.', 'Ievadiet tekstu kontam.');
        case 'message_too_long': return l(`Текст для кабинета длиннее ${error.max ?? 5000} символов.`, `The account text is longer than ${error.max ?? 5000} characters.`, `Konta teksts ir garāks par ${error.max ?? 5000} rakstzīmēm.`);
        case 'card_variables': return l('В тексте для кабинета переменные не подставляются: уберите {first_name}, {last_name}, {email}.', 'Variables are not filled in the account text: remove {first_name}, {last_name}, {email}.', 'Konta tekstā mainīgie netiek aizstāti: noņemiet {first_name}, {last_name}, {email}.');
        case 'invalid_link': return l('Ссылка для кабинета — только внутренний путь, начинающийся с / (например /lv/catalog).', 'The account link must be an internal path beginning with / (for example /lv/catalog).', 'Konta saitei jābūt iekšējam ceļam, kas sākas ar / (piemēram /lv/catalog).');
        case 'invalid_app_image': return l('Изображение для кабинета недоступно. Выберите его заново.', 'The account image is not available. Choose it again.', 'Konta attēls nav pieejams. Izvēlieties to vēlreiz.');
        case 'invalid_attachments':
        case 'asset_not_found': return l('Вложение недоступно. Удалите его и загрузите заново (не больше 3 файлов).', 'An attachment is not available. Remove it and upload it again (at most 3 files).', 'Pielikums nav pieejams. Noņemiet to un augšupielādējiet vēlreiz (ne vairāk kā 3 faili).');
        case 'attachments_too_large': return l('Вложения больше 20 МБ вместе.', 'The attachments exceed 20 MB together.', 'Pielikumi kopā pārsniedz 20 MB.');
        case 'channel_empty': return l('Выбранным получателям по этому каналу ничего не будет доставлено.', 'Nothing will be delivered to the selected recipients through this channel.', 'Izvēlētajiem saņēmējiem pa šo kanālu nekas netiks piegādāts.');
        case 'service_confirm': return l('Подтвердите, что это служебное сообщение, а не реклама.', 'Confirm that this is a service message, not advertising.', 'Apstipriniet, ka šī ir servisa ziņa, nevis reklāma.');
        case 'forbidden':
        case 'unauthorized': return l('Нет прав на эту отправку.', 'You have no permission for this send.', 'Jums nav tiesību uz šo sūtīšanu.');
        case 'in_progress': return l('Эта рассылка уже выполняется.', 'This mailing is already being sent.', 'Šī izsūtne jau tiek sūtīta.');
        // Drafts (stage 4b): saving the form and sending the saved draft.
        case 'draft_conflict': return l('Черновик уже изменён в другой вкладке или другим администратором. Ничего не отправлено: выберите вариант в строке черновика.', 'The draft was already changed in another tab or by another administrator. Nothing was sent: choose an option in the draft line.', 'Melnraksts jau ir mainīts citā cilnē vai cita administratora. Nekas nav nosūtīts: izvēlieties iespēju melnraksta rindā.');
        case 'draft_not_editable': return l('Эта рассылка уже отправляется или отправлена. Повторно она не отправляется.', 'This mailing is already being sent or was sent. It is not sent again.', 'Šī izsūtne jau tiek sūtīta vai ir nosūtīta. Atkārtoti tā netiek sūtīta.');
        case 'draft_not_found': return l('Черновик удалён или недоступен. Ничего не отправлено.', 'The draft was deleted or is not available. Nothing was sent.', 'Melnraksts ir dzēsts vai nav pieejams. Nekas nav nosūtīts.');
        case 'draft_not_saved': return l('Черновик не сохранён, поэтому не отправлен. Сохраните его и повторите.', 'The draft is not saved, so it was not sent. Save it and try again.', 'Melnraksts nav saglabāts, tāpēc nav nosūtīts. Saglabājiet to un mēģiniet vēlreiz.');
        case 'invalid_draft':
        case 'draft_route_mismatch': return l('Черновик не подходит для этой отправки. Откройте его заново.', 'The draft does not fit this send. Open it again.', 'Melnraksts neder šai sūtīšanai. Atveriet to vēlreiz.');
        case 'invalid_content': return l(`Черновик не сохранён: проверьте содержимое${where}.`, `The draft is not saved: check the content${where}.`, `Melnraksts nav saglabāts: pārbaudiet saturu${where}.`);
        case 'content_too_large': return l('Черновик слишком большой для сохранения. Сократите текст или число получателей.', 'The draft is too large to save. Shorten the text or the recipient list.', 'Melnraksts ir pārāk liels saglabāšanai. Saīsiniet tekstu vai saņēmēju sarakstu.');
        // The request may have been processed: part of the letters may already be sent.
        case 'network':
        case 'internal_error': return l(
            'Сервер не подтвердил отправку. Часть писем могла уйти — не отправляйте повторно, пока не проверите результат.',
            'The server did not confirm the send. Some letters may have gone out — do not send again until you have checked the result.',
            'Serveris neapstiprināja nosūtīšanu. Daļa vēstuļu var būt nosūtīta — nesūtiet atkārtoti, kamēr neesat pārbaudījis rezultātu.'
        );
        case 'invalid_document': {
            if (error.reason === 'invalid_link') return l(`Ссылка должна начинаться с https:// или быть адресом страницы магазина (/lv/…)${where}.`, `A link must start with https:// or be a shop page path (/lv/…)${where}.`, `Saitei jāsākas ar https:// vai jābūt veikala lapas ceļam (/lv/…)${where}.`);
            if (error.reason === 'invalid_asset') return l(`Выберите изображение${where}.`, `Choose an image${where}.`, `Izvēlieties attēlu${where}.`);
            if (error.reason === 'required' && field === 'label') return l(`Введите текст кнопки${where}.`, `Enter the button text${where}.`, `Ievadiet pogas tekstu${where}.`);
            if (error.reason === 'too_many_images') return l(`Не больше ${MAIL_LIMITS.images} изображений в письме.`, `At most ${MAIL_LIMITS.images} images per letter.`, `Ne vairāk kā ${MAIL_LIMITS.images} attēli vēstulē.`);
            if (error.reason === 'too_many_buttons') return l(`Не больше ${MAIL_LIMITS.buttons} кнопок в письме.`, `At most ${MAIL_LIMITS.buttons} buttons per letter.`, `Ne vairāk kā ${MAIL_LIMITS.buttons} pogas vēstulē.`);
            if (error.reason === 'too_many' && error.path === 'blocks') return l(`Не больше ${MAIL_LIMITS.blocks} блоков в письме.`, `At most ${MAIL_LIMITS.blocks} blocks per letter.`, `Ne vairāk kā ${MAIL_LIMITS.blocks} bloki vēstulē.`);
            if (error.reason === 'too_long' && error.path === 'blocks') return l(`Текст письма длиннее ${MAIL_LIMITS.documentText} символов.`, `The letter text is longer than ${MAIL_LIMITS.documentText} characters.`, `Vēstules teksts ir garāks par ${MAIL_LIMITS.documentText} rakstzīmēm.`);
            if (error.reason === 'too_long' || error.reason === 'too_many') return l(`Превышен допустимый размер${where}: сократите текст.`, `Over the allowed size${where}: shorten the text.`, `Pārsniegts pieļaujamais apjoms${where}: saīsiniet tekstu.`);
            if (error.reason === 'invalid_characters') return l(`Текст содержит недопустимые символы${where}.`, `The text contains characters that are not allowed${where}.`, `Tekstā ir neatļautas rakstzīmes${where}.`);
            return l(`Проверьте содержимое письма${where}.`, `Check the letter content${where}.`, `Pārbaudiet vēstules saturu${where}.`);
        }
        default: return l('Не удалось отправить рассылку. Попробуйте ещё раз.', 'The mailing could not be sent. Try again.', 'Izsūtni neizdevās nosūtīt. Mēģiniet vēlreiz.');
    }
}
