'use client';

import { AlertTriangle, CheckCircle, Info, Tag } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAdminLocale } from '@/lib/use-admin-locale';
import type { NotificationType } from '@/lib/notification-eligibility';
import {
    CARD_MESSAGE_MAX, CARD_TITLE_MAX, MAX_ATTACHMENTS, hasMailVariables, isInternalPath, letterImages, type AccountCard,
} from './account-send-model';
import type { MailDraft } from './editor/useMailDraft';
import { emailReasonText, reasonsText } from './AccountRecipientPicker';
import type { AccountSendState } from './useAccountSend';

const NO_IMAGE = 'none';
// The same look as the client's card (components/account/NotificationItem.tsx).
const CARD_STYLE: Record<NotificationType, { icon: React.ElementType; border: string; iconColor: string }> = {
    info: { icon: Info, border: 'border-l-primary/70', iconColor: 'text-primary' },
    success: { icon: CheckCircle, border: 'border-l-emerald-400', iconColor: 'text-emerald-500' },
    warning: { icon: AlertTriangle, border: 'border-l-amber-400', iconColor: 'text-amber-500' },
    promo: { icon: Tag, border: 'border-l-purple-400', iconColor: 'text-purple-500' },
};

/** What the card fields need: a send's state, or a template's card (stage 4c). */
export type CardFieldsState = Pick<AccountSendState, 'card' | 'setCard' | 'type' | 'sendsEmail' | 'fillCardFromLetter' | 'attachments'>;

/**
 * «В личном кабинете»: the card the client sees in the account (Р5) — title, plain text, an
 * internal link and an optional image from the letter's images. Not personalised.
 */
export function AccountCardFields({ state, draft, idPrefix, disabled }: {
    state: CardFieldsState
    draft: MailDraft
    idPrefix: string
    disabled: boolean
}): React.ReactElement {
    const { l } = useAdminLocale();
    const card = state.card;
    const images = letterImages(draft.docForSend);
    // A chosen image stays listed after it was removed from the letter (the route accepts it).
    const imageOptions = card.image && !images.some((i) => i.asset === card.image) ? [...images, { asset: card.image, alt: card.image }] : images;
    const title = card.title.trim();
    const message = card.message.trim();
    const link = card.link.trim();
    const linkInvalid = !!link && !isInternalPath(link);
    const variables = hasMailVariables(card.title) || hasMailVariables(card.message);

    return (
        <section aria-labelledby={`${idPrefix}-card-title`} className="account-card space-y-3 rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <h3 id={`${idPrefix}-card-title`} className="text-sm font-medium">{l('В личном кабинете', 'In the personal account', 'Personīgajā kontā')}</h3>
                    <p className="text-xs text-muted-foreground">
                        {l(
                            'Карточка в разделе «Уведомления» личного кабинета. Обычный текст без переменных — он одинаков для всех.',
                            'A card under «Notifications» in the personal account. Plain text without variables — it is the same for everyone.',
                            'Kartīte personīgā konta sadaļā «Paziņojumi». Vienkāršs teksts bez mainīgajiem — tas visiem ir vienāds.'
                        )}
                    </p>
                </div>
                {state.sendsEmail && (
                    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={state.fillCardFromLetter}>
                        {l('Заполнить из письма', 'Fill from the letter', 'Aizpildīt no vēstules')}
                    </Button>
                )}
            </div>

            <div className="space-y-1">
                <label htmlFor={`${idPrefix}-card-heading`} className="block text-sm font-medium">{l('Заголовок', 'Title', 'Virsraksts')}<span className="ml-0.5 text-destructive">*</span></label>
                <Input id={`${idPrefix}-card-heading`} value={card.title} maxLength={CARD_TITLE_MAX + 50} disabled={disabled} aria-invalid={title.length > CARD_TITLE_MAX || hasMailVariables(card.title)}
                    onChange={(e) => state.setCard({ title: e.target.value })} />
                <p className={`text-right text-[11px] ${title.length > CARD_TITLE_MAX ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>{title.length} / {CARD_TITLE_MAX}</p>
            </div>
            <div className="space-y-1">
                <label htmlFor={`${idPrefix}-card-message`} className="block text-sm font-medium">{l('Текст', 'Text', 'Teksts')}<span className="ml-0.5 text-destructive">*</span></label>
                <Textarea id={`${idPrefix}-card-message`} value={card.message} rows={5} disabled={disabled} aria-invalid={message.length > CARD_MESSAGE_MAX || hasMailVariables(card.message)}
                    onChange={(e) => state.setCard({ message: e.target.value })} />
                <p className={`text-right text-[11px] ${message.length > CARD_MESSAGE_MAX ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>{message.length} / {CARD_MESSAGE_MAX}</p>
                {variables && (
                    <p className="text-xs font-medium text-destructive">
                        {l('Переменные в кабинете не подставляются: уберите {first_name}, {last_name}, {email}.', 'Variables are not filled in the account: remove {first_name}, {last_name}, {email}.', 'Kontā mainīgie netiek aizstāti: noņemiet {first_name}, {last_name}, {email}.')}
                    </p>
                )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                    <label htmlFor={`${idPrefix}-card-link`} className="block text-sm font-medium">{l('Ссылка «Перейти» (необязательно)', '«Open» link (optional)', 'Saite «Atvērt» (pēc izvēles)')}</label>
                    <Input id={`${idPrefix}-card-link`} value={card.link} disabled={disabled} aria-invalid={linkInvalid} placeholder="/lv/catalog"
                        onChange={(e) => state.setCard({ link: e.target.value })} />
                    <p className={`text-[11px] ${linkInvalid ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
                        {l('Только страница магазина: путь, начинающийся с /', 'Shop pages only: a path beginning with /', 'Tikai veikala lapa: ceļš, kas sākas ar /')}
                    </p>
                </div>
                <div className="space-y-1">
                    <label htmlFor={`${idPrefix}-card-image`} className="block text-sm font-medium">{l('Изображение (необязательно)', 'Image (optional)', 'Attēls (pēc izvēles)')}</label>
                    <Select value={card.image || NO_IMAGE} disabled={disabled || imageOptions.length === 0} onValueChange={(v) => state.setCard({ image: v === NO_IMAGE ? '' : v })}>
                        <SelectTrigger id={`${idPrefix}-card-image`} className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value={NO_IMAGE}>{l('Без изображения', 'No image', 'Bez attēla')}</SelectItem>
                            {imageOptions.map((image, index) => (
                                <SelectItem key={image.asset} value={image.asset}>{`${index + 1}. ${image.alt || image.asset}`}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <p className="text-[11px] text-muted-foreground">{l('Из изображений письма', 'From the letter’s images', 'No vēstules attēliem')}</p>
                </div>
            </div>

            <div className="space-y-1">
                <p className="text-sm font-medium">{l('Предпросмотр карточки', 'Card preview', 'Kartītes priekšskatījums')}</p>
                <AccountCardPreview card={card} type={state.type} attachments={state.attachments} />
            </div>
        </section>
    );
}

/** The card as the client sees it in the account (also the template preview, stage 4c). */
export function AccountCardPreview({ card, type, attachments }: {
    card: AccountCard
    type: NotificationType
    attachments: { path: string; name: string }[]
}): React.ReactElement {
    const { l } = useAdminLocale();
    const title = card.title.trim();
    const message = card.message.trim();
    const link = card.link.trim();
    const style = CARD_STYLE[type];
    const Icon = style.icon;
    return (
        <div className={`account-card__preview flex max-w-xl gap-3 rounded-lg border border-l-4 border-border bg-muted/40 p-4 ${style.border}`}>
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconColor}`} aria-hidden />
            <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-semibold leading-snug">{title || '—'}</p>
                <p className="mt-1 whitespace-pre-line break-words text-xs leading-relaxed text-muted-foreground">{message || l('Текст карточки', 'Card text', 'Kartītes teksts')}</p>
                {card.image && (
                    // eslint-disable-next-line @next/next/no-img-element -- uploaded mailing image, size unknown
                    <img src={`/api/media/${card.image}`} alt="" className="mt-3 max-h-64 w-full rounded-lg object-cover" />
                )}
                {attachments.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                        {attachments.map((file) => <span key={file.path} className="rounded-md border border-border px-2 py-1 text-[11px] text-primary">📎 {file.name}</span>)}
                    </div>
                )}
                {link && isInternalPath(link) && <p className="mt-2 text-xs font-medium text-primary">{l('Перейти →', 'Open →', 'Atvērt →')}</p>}
            </div>
        </div>
    );
}

/** Attachments (В2): for clients with an account, sent with the email and shown on the card. */
export function AttachmentsField({ state, disabled }: { state: AccountSendState; disabled: boolean }): React.ReactElement {
    const { l } = useAdminLocale();
    return (
        <div className="space-y-2 rounded-lg border border-border p-4">
            <div>
                <p className="text-sm font-medium">{l('Вложения', 'Attachments', 'Pielikumi')} ({state.attachments.length}/{MAX_ATTACHMENTS})</p>
                <p className="text-xs text-muted-foreground">
                    {l(
                        'PDF или изображения · до 10 МБ каждый, до 20 МБ вместе. Прикладываются к письму и показываются в карточке кабинета.',
                        'PDF or images · up to 10 MB each, 20 MB together. Attached to the letter and shown on the account card.',
                        'PDF vai attēli · līdz 10 MB katram, kopā līdz 20 MB. Pievienoti vēstulei un parādīti konta kartītē.'
                    )}
                </p>
            </div>
            <Input type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp,image/gif,image/avif"
                disabled={disabled || state.uploading || state.attachments.length >= MAX_ATTACHMENTS}
                aria-label={l('Добавить вложения', 'Add attachments', 'Pievienot pielikumus')}
                onChange={(event) => { void state.uploadAttachments(event.target.files); event.target.value = ''; }} className="text-xs" />
            {state.uploading && <p className="text-xs text-muted-foreground">{l('Загрузка…', 'Uploading…', 'Augšupielādē…')}</p>}
            {state.uploadError && <p role="alert" className="text-xs text-destructive">{state.uploadError}</p>}
            {state.attachments.map((file) => (
                <div key={file.path} className="flex items-center justify-between gap-2 rounded bg-muted px-2 py-1 text-xs">
                    <span className="truncate">📎 {file.name}</span>
                    <Button type="button" variant="ghost" size="sm" className="h-6 px-2" disabled={disabled} aria-label={l('Убрать вложение', 'Remove attachment', 'Noņemt pielikumu')}
                        onClick={() => state.removeAttachment(file.path)}>×</Button>
                </div>
            ))}
        </div>
    );
}

/** The route's result: cards created, letters sent, skipped and stopped at send time. */
export function AccountSendResultView({ state }: { state: AccountSendState }): React.ReactElement | null {
    const { l } = useAdminLocale();
    const r = state.result;
    if (!r) return null;
    const stopped = (r.emailsStoppedAtSend?.opted_out ?? 0) + (r.emailsStoppedAtSend?.no_consent ?? 0);
    const notAccepted = (r.emailsFailed ?? 0) - (r.emailsUnknown ?? 0);
    const excluded = state.sendsEmail ? reasonsText(r.emailExcluded, (reason) => emailReasonText(reason, l)) : '';
    return (
        <div role="status" className={`space-y-1 rounded-lg border px-4 py-3 ${(r.emailsFailed ?? 0) === 0 ? 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20' : 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20'}`}>
            <p className="text-sm font-medium">
                {l(
                    `Принято SMTP: ${r.emailsSent ?? 0}. Создано карточек: ${r.appDelivered ?? 0} (выбрано ${r.selected ?? 0}).`,
                    `Accepted by SMTP: ${r.emailsSent ?? 0}. Account cards created: ${r.appDelivered ?? 0} (${r.selected ?? 0} selected).`,
                    `SMTP pieņēma: ${r.emailsSent ?? 0}. Izveidotas konta kartītes: ${r.appDelivered ?? 0} (atlasīti ${r.selected ?? 0}).`
                )}
            </p>
            {!!r.emailsUnknown && <p>{l('Неизвестный исход SMTP', 'Unknown SMTP outcome', 'Nezināms SMTP iznākums')}: {r.emailsUnknown}</p>}
            {notAccepted > 0 && <p className="text-xs text-red-700 dark:text-red-300">{l(`Не принято SMTP: ${notAccepted}`, `Not accepted by SMTP: ${notAccepted}`, `SMTP nepieņēma: ${notAccepted}`)}</p>}
            {(r.emailsSharedAddress ?? 0) > 0 && <p className="text-xs text-muted-foreground">{l(`Общий адрес у нескольких аккаунтов — одно письмо: ${r.emailsSharedAddress}`, `Accounts sharing an address — one letter: ${r.emailsSharedAddress}`, `Konti ar kopīgu adresi — viena vēstule: ${r.emailsSharedAddress}`)}</p>}
            {excluded && <p className="text-xs text-muted-foreground">{l('Без письма', 'No letter', 'Bez vēstules')}: {excluded}</p>}
            {stopped > 0 && (
                <p className="text-xs font-medium text-red-700 dark:text-red-300">
                    {l(`Остановлено при отправке (отписка или отзыв согласия во время рассылки): ${stopped}`, `Stopped at send time (opt-out or consent withdrawn during the send): ${stopped}`, `Apturēti sūtīšanas brīdī (atteikums vai atsaukta piekrišana sūtīšanas laikā): ${stopped}`)}
                </p>
            )}
        </div>
    );
}
