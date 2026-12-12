'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { localizePath, resolveLanguage } from '@/lib/i18n-routing';
import { SAVED_MAIL_LIMITS, type MailTemplateKind } from '@/lib/mailings/saved-mail';
import type { MailDocument } from '@/lib/mailings/document';
import { MAILINGS_PATH, SERVICE_TYPES, type ServiceNotificationType } from '../mailing-model';
import { MailingsTabs } from '../MailingsTabs';
import { MailingsHelp } from '../MailingsHelp';
import { MailContentFields } from '../editor/MailContentFields';
import { useMailDraft } from '../editor/useMailDraft';
import { AccountCardFields, type CardFieldsState } from '../AccountCardFields';
import { cardFromLetter, type AccountCard } from '../account-send-model';
import { copyDraftName } from '../draft-model';
import {
    emptyTemplateContent, templateContent, templateErrorMessage, templateKindLabel, templatePreviewOptions,
    type OpenedTemplate,
} from '../template-model';
import { useTemplatePersistence } from './useTemplatePersistence';

const ID = 'mailing-template';

/**
 * The template editor (stage 4c): the same letter editor, preview and account card as a mailing,
 * without recipients, a channel, attachments or a send. Autosaved like a draft; a newer revision
 * saved elsewhere is never overwritten. «Создать рассылку» opens a new mailing with a copy.
 */
export default function TemplateEditor({ opened, kind, editable, canSend }: {
    /** null: a new template of `kind`. */
    opened: OpenedTemplate | null
    kind: MailTemplateKind
    /** The caller may change this kind (a service template needs canNotify). */
    editable: boolean
    /** The caller may send a mailing of this kind. */
    canSend: boolean
}): React.ReactElement {
    const { l, locale, language } = useAdminLocale();
    const initial = opened?.content ?? emptyTemplateContent(kind);
    const draft = useMailDraft({ subject: initial.subject, doc: initial.document as MailDocument });
    const [type, setType] = useState(initial.type);
    const [card, setCardState] = useState<AccountCard>(initial.card);
    const cardState: CardFieldsState = {
        card,
        setCard: (update) => setCardState((current) => ({ ...current, ...update })),
        type,
        sendsEmail: true,
        fillCardFromLetter: () => setCardState(cardFromLetter(draft.subject, draft.docForSend)),
        attachments: [],
    };
    const content = useMemo(() => templateContent({ subject: draft.subject, doc: draft.doc, type, card }), [draft.subject, draft.doc, type, card]);
    const persistence = useTemplatePersistence({
        kind, opened, content, editable,
        warning: l('Изменения шаблона ещё не сохранены. Уйти со страницы и потерять их?', 'The template changes are not saved yet. Leave the page and lose them?', 'Veidnes izmaiņas vēl nav saglabātas. Pamest lapu un tās zaudēt?'),
        copyName: (name) => copyDraftName(name, l),
    });
    const { state } = persistence;
    const locked = persistence.readonly;
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const time = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : '');
    const dateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : '—');
    const typeLabel = (value: ServiceNotificationType): string => ({
        info: l('Информация', 'Information', 'Informācija'),
        success: l('Успешно выполнено', 'Completed', 'Izpildīts'),
        warning: l('Важно / предупреждение', 'Important / warning', 'Svarīgi / brīdinājums'),
    })[value];

    const indicator = (() => {
        switch (state.phase) {
            case 'empty': return { tone: 'muted', text: l('Шаблон сохранится автоматически после первого ввода', 'The template is saved automatically after the first input', 'Veidne tiks saglabāta automātiski pēc pirmās ievades') };
            case 'unsaved': return { tone: 'muted', text: l('Не сохранено', 'Not saved', 'Nav saglabāts') };
            case 'saving': return { tone: 'muted', text: l('Сохранение…', 'Saving…', 'Saglabā…') };
            case 'saved': return { tone: 'ok', text: l(`Сохранено в ${time(state.savedAt)}`, `Saved at ${time(state.savedAt)}`, `Saglabāts ${time(state.savedAt)}`) };
            case 'error': return { tone: 'error', text: l('Ошибка сохранения', 'Saving failed', 'Saglabāšana neizdevās') };
            case 'conflict': return { tone: 'error', text: l('Конфликт', 'Conflict', 'Konflikts') };
            case 'missing': return { tone: 'error', text: l('Шаблон удалён', 'The template was deleted', 'Veidne ir dzēsta') };
            default: return null;
        }
    })();
    const toneClass = indicator?.tone === 'ok' ? 'text-green-700 dark:text-green-400' : indicator?.tone === 'error' ? 'text-destructive' : 'text-muted-foreground';

    const copy = async () => {
        setBusy(true);
        setActionError(null);
        const result = await persistence.saveAsCopy();
        if (!result.ok) setActionError(templateErrorMessage(result.hint, l));
        setBusy(false);
    };
    // A new mailing from this template: saved first, so the mailing gets what is on the screen.
    const createMailing = async () => {
        setBusy(true);
        setActionError(null);
        let id = state.id;
        if (!locked) {
            const saved = await persistence.save();
            if (!saved.ok) {
                setActionError(templateErrorMessage(saved.hint, l));
                setBusy(false);
                return;
            }
            id = saved.id;
        }
        if (!id) { setBusy(false); return; }
        window.location.assign(localizePath(`${MAILINGS_PATH}?template=${encodeURIComponent(id)}`, resolveLanguage(language)));
    };

    return (
        <main className="mailing-template w-full space-y-6 py-4 text-foreground">
            <div>
                <h1 className="text-3xl font-bold">{l('Рассылки', 'Mailings', 'Izsūtnes')}</h1>
                <MailingsTabs current="templates" />
                <MailingsHelp />
            </div>

            <section className="space-y-5 rounded-xl border border-border bg-card p-5">
                <div className="mailing-template__bar space-y-2 rounded-md border border-border bg-muted/30 px-3 py-2">
                    <div className="flex flex-wrap items-center gap-3">
                        <label htmlFor={`${ID}-name`} className="text-sm font-medium">{l('Шаблон', 'Template', 'Veidne')}</label>
                        <Input id={`${ID}-name`} value={persistence.name} maxLength={SAVED_MAIL_LIMITS.name} disabled={locked}
                            placeholder={l('Без названия', 'Untitled', 'Bez nosaukuma')} onChange={(e) => persistence.setName(e.target.value)}
                            className="h-8 w-full max-w-xs" />
                        <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">{templateKindLabel(kind, type, l)}</span>
                        {indicator && <span aria-live="polite" className={`text-xs ${toneClass}`}>{indicator.text}</span>}
                        {!locked && (
                            <Button type="button" size="sm" variant="outline"
                                disabled={state.phase === 'saving' || state.phase === 'empty' || state.phase === 'conflict' || state.phase === 'missing' || (state.phase === 'saved' && !state.dirty)}
                                onClick={() => void persistence.save()}>
                                {state.phase === 'error' ? l('Повторить', 'Retry', 'Mēģināt vēlreiz') : l('Сохранить шаблон', 'Save template', 'Saglabāt veidni')}
                            </Button>
                        )}
                        {canSend && state.phase !== 'conflict' && state.phase !== 'missing' && (
                            <Button type="button" size="sm" disabled={busy || state.phase === 'empty'} onClick={() => void createMailing()}>
                                {l('Создать рассылку', 'Create a mailing', 'Izveidot izsūtni')}
                            </Button>
                        )}
                    </div>
                    {/* Who wrote the opened template (not shown for a copy made in this tab). */}
                    {opened && state.id === opened.id && (
                        <p className="text-[11px] text-muted-foreground">
                            {l('Автор', 'Author', 'Autors')}: {opened.createdByName}, {dateTime(opened.createdAt)} · {l('изменил', 'changed by', 'mainīja')} {opened.updatedByName}, {dateTime(opened.updatedAt)}
                        </p>
                    )}
                    {locked && (
                        <p role="status" className="text-xs text-muted-foreground">
                            {l('Служебные шаблоны изменяют только администраторы с правом служебных уведомлений. Шаблон открыт для просмотра.', 'Only administrators who may send service notifications change service templates. The template is open for viewing.', 'Servisa veidnes maina tikai administratori ar tiesībām sūtīt servisa paziņojumus. Veidne ir atvērta apskatei.')}
                        </p>
                    )}
                    {state.phase === 'error' && state.error && (
                        <p role="alert" className="text-xs text-destructive">
                            {templateErrorMessage(state.error, l)} {l('Изменения пока только в этой вкладке.', 'The changes are only in this tab so far.', 'Izmaiņas pagaidām ir tikai šajā cilnē.')}
                        </p>
                    )}
                    {state.phase === 'conflict' && (
                        <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
                            <p>
                                {l(
                                    `Шаблон уже изменён в другой вкладке или другим администратором${state.conflict?.updatedByName ? ` (${state.conflict.updatedByName}${state.conflict.updatedAt ? `, ${dateTime(state.conflict.updatedAt)}` : ''})` : ''}. Автосохранение остановлено, ваши правки не сохранены и ничего не перезаписано.`,
                                    `The template was already changed in another tab or by another administrator${state.conflict?.updatedByName ? ` (${state.conflict.updatedByName}${state.conflict.updatedAt ? `, ${dateTime(state.conflict.updatedAt)}` : ''})` : ''}. Autosave stopped; your changes are not saved and nothing was overwritten.`,
                                    `Veidne jau ir mainīta citā cilnē vai cita administratora${state.conflict?.updatedByName ? ` (${state.conflict.updatedByName}${state.conflict.updatedAt ? `, ${dateTime(state.conflict.updatedAt)}` : ''})` : ''}. Automātiskā saglabāšana apturēta; jūsu izmaiņas nav saglabātas, nekas nav pārrakstīts.`
                                )}
                            </p>
                            <div className="flex flex-wrap gap-2">
                                <ConfirmActionDialog
                                    title={l('Открыть сохранённую версию?', 'Open the saved version?', 'Atvērt saglabāto versiju?')}
                                    description={l('Ваши несохранённые правки в этой вкладке будут потеряны.', 'Your unsaved changes in this tab will be lost.', 'Jūsu nesaglabātās izmaiņas šajā cilnē tiks zaudētas.')}
                                    confirmLabel={l('Открыть сохранённую', 'Open the saved one', 'Atvērt saglabāto')}
                                    cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                                    onConfirm={persistence.openSaved}
                                    trigger={<Button type="button" size="sm" variant="outline">{l('Открыть сохранённую версию', 'Open the saved version', 'Atvērt saglabāto versiju')}</Button>}
                                />
                                <Button type="button" size="sm" disabled={busy} onClick={() => void copy()}>
                                    {l('Сохранить мои правки как копию', 'Save my changes as a copy', 'Saglabāt manas izmaiņas kā kopiju')}
                                </Button>
                            </div>
                        </div>
                    )}
                    {state.phase === 'missing' && (
                        <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
                            <p>{l('Этот шаблон удалён. Ваши правки можно сохранить как новый шаблон.', 'This template was deleted. Your changes can be saved as a new template.', 'Šī veidne ir dzēsta. Jūsu izmaiņas var saglabāt kā jaunu veidni.')}</p>
                            <Button type="button" size="sm" disabled={busy} onClick={() => void copy()}>
                                {l('Сохранить как новый шаблон', 'Save as a new template', 'Saglabāt kā jaunu veidni')}
                            </Button>
                        </div>
                    )}
                    {actionError && <p role="alert" className="text-xs text-destructive">{actionError}</p>}
                </div>

                <p className="text-xs text-muted-foreground">
                    {l(
                        'Шаблон хранит тему, текст рядом с темой, письмо, тип сообщения и карточку кабинета. Получателей, канала и вложений в шаблоне нет — их выбирают в каждой рассылке. Сохранение шаблона ничего не отправляет.',
                        'A template keeps the subject, the preview text, the letter, the message type and the account card. It has no recipients, channel or attachments — they are chosen in each mailing. Saving a template sends nothing.',
                        'Veidne glabā tēmu, tekstu blakus tēmai, vēstuli, ziņas tipu un konta kartīti. Tajā nav saņēmēju, kanāla un pielikumu — tos izvēlas katrā izsūtnē. Veidnes saglabāšana neko nesūta.'
                    )}
                </p>

                {kind === 'service' && (
                    <div className="max-w-xs space-y-1">
                        <label htmlFor={`${ID}-type`} className="block text-sm font-medium">{l('Тип уведомления', 'Notification type', 'Paziņojuma tips')}</label>
                        <Select value={type} disabled={locked} onValueChange={(v) => setType(v as ServiceNotificationType)}>
                            <SelectTrigger id={`${ID}-type`} className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                {SERVICE_TYPES.map((value) => <SelectItem key={value} value={value}>{typeLabel(value)}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>
                )}

                <MailContentFields draft={draft} idPrefix={ID} disabled={locked} errorBlock={null} {...templatePreviewOptions(kind, type)} />
                <AccountCardFields state={cardState} draft={draft} idPrefix={ID} disabled={locked} />

                <div className="flex flex-wrap gap-2">
                    <Button asChild size="sm" variant="ghost"><LocalizedLink href={`${MAILINGS_PATH}/templates`}>{l('К шаблонам', 'To templates', 'Uz veidnēm')}</LocalizedLink></Button>
                </div>
            </section>
        </main>
    );
}
