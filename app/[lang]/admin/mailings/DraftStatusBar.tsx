'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { SAVED_MAIL_LIMITS } from '@/lib/mailings/saved-mail';
import { mailErrorMessage } from './editor/mail-editor-model';
import { MAILINGS_PATH } from './mailing-model';
import { copyAudienceHint, copyDraftName, draftStatusHint, draftStatusLabel, sendingLooksStale } from './draft-model';
import { SaveAsTemplate } from './SaveAsTemplate';
import { SendTestEmail } from './SendTestEmail';
import { useMailingScheduling } from './MailingsTabs';
import { MailingHistoryLink } from './SendFeedback';
import type { DraftPersistence } from './useDraftPersistence';

export { copyDraftName } from './draft-model';

/** Opens a copy of a draft as a new draft; resolves to the copy's id or an error code. */
export async function duplicateDraft(id: string, name: string): Promise<{ id: string } | { error: string }> {
    try {
        const res = await fetch(`/api/admin/mailings/drafts/${encodeURIComponent(id)}/duplicate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name }),
        });
        const data = await res.json().catch(() => ({})) as { id?: unknown; error?: unknown };
        if (res.ok && typeof data.id === 'string') return { id: data.id };
        return { error: typeof data.error === 'string' ? data.error : 'internal_error' };
    } catch {
        return { error: 'network' };
    }
}

/**
 * The draft line of the mailing form: name, save state («Не сохранено», «Сохранение…», «Сохранено
 * в 12:03», «Ошибка сохранения — Повторить»), «Сохранить черновик», and the choices after a
 * conflict, a deleted draft or a send.
 */
export function DraftStatusBar({ draft, idPrefix, canTest = false }: {
    draft: DraftPersistence
    idPrefix: string
    /** The caller may send a test letter of this scenario (stage 5c); the test route checks again. */
    canTest?: boolean
}): React.ReactElement {
    const { l, locale } = useAdminLocale();
    const { state } = draft;
    const canSchedule = useMailingScheduling();
    const [copyError, setCopyError] = useState<string | null>(null);
    const [copyNotice, setCopyNotice] = useState<boolean | null>(null);
    const [copying, setCopying] = useState(false);
    const time = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : '');
    const dateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : '');

    const indicator = (() => {
        switch (state.phase) {
            case 'empty': return { tone: 'muted', text: l('Черновик сохранится автоматически после первого ввода', 'The draft is saved automatically after the first input', 'Melnraksts tiks saglabāts automātiski pēc pirmās ievades') };
            case 'unsaved': return { tone: 'muted', text: l('Не сохранено', 'Not saved', 'Nav saglabāts') };
            case 'saving': return { tone: 'muted', text: l('Сохранение…', 'Saving…', 'Saglabā…') };
            case 'saved': return { tone: 'ok', text: l(`Сохранено в ${time(state.savedAt)}`, `Saved at ${time(state.savedAt)}`, `Saglabāts ${time(state.savedAt)}`) };
            case 'error': return { tone: 'error', text: l('Ошибка сохранения', 'Saving failed', 'Saglabāšana neizdevās') };
            case 'conflict': return { tone: 'error', text: l('Конфликт', 'Conflict', 'Konflikts') };
            case 'missing': return { tone: 'error', text: l('Черновик удалён', 'The draft was deleted', 'Melnraksts ir dzēsts') };
            default: return null;
        }
    })();
    const toneClass = indicator?.tone === 'ok' ? 'text-green-700 dark:text-green-400' : indicator?.tone === 'error' ? 'text-destructive' : 'text-muted-foreground';

    const copy = async () => {
        setCopying(true);
        setCopyError(null);
        setCopyNotice(null);
        const result = await draft.saveAsCopy();
        if (!result.ok) setCopyError(mailErrorMessage(result.hint, l));
        else setCopyNotice(!!draft.content.audience);
        setCopying(false);
    };
    const duplicateAndOpen = async () => {
        if (!state.id) return;
        setCopying(true);
        setCopyError(null);
        const result = await duplicateDraft(state.id, copyDraftName(draft.name, l));
        if ('id' in result) {
            window.location.assign(new URL(window.location.href).origin + window.location.pathname + `?draft=${encodeURIComponent(result.id)}&copied=1`);
            return;
        }
        setCopyError(mailErrorMessage({ error: result.error === 'attachment_not_found' ? 'asset_not_found' : result.error }, l));
        setCopying(false);
    };

    if (state.phase === 'readonly') {
        const stale = sendingLooksStale(state.status ?? '', state.savedAt);
        const warn = state.status !== 'sent';
        return (
            <div role="status" className={`mailing-draft space-y-2 rounded-lg border px-4 py-3 text-sm ${warn ? 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20' : 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20'}`}>
                <p className="font-medium">
                    {draft.name.trim() ? `«${draft.name.trim()}» — ` : ''}{draftStatusLabel(state.status ?? 'sending', l, stale)}
                </p>
                <p className="text-xs">{draftStatusHint(state.status ?? 'sending', l, stale)}</p>
                <div className="flex flex-wrap gap-2">
                    {state.status === 'scheduled' && canSchedule
                        ? <Button asChild size="sm" variant="outline"><LocalizedLink href={MAILINGS_PATH + '/scheduled'}>{l('Запланированные', 'Scheduled', 'Ieplānotās')}</LocalizedLink></Button>
                        : <MailingHistoryLink check={state.status !== 'sent'} />}
                    {state.status !== 'sending' || stale ? (
                        <Button type="button" size="sm" variant="outline" disabled={copying} onClick={() => void duplicateAndOpen()}>
                            {l('Дублировать', 'Duplicate', 'Dublēt')}
                        </Button>
                    ) : null}
                    <Button asChild size="sm" variant="outline"><LocalizedLink href={MAILINGS_PATH}>{l('Новая рассылка', 'New mailing', 'Jauna izsūtne')}</LocalizedLink></Button>
                    <Button asChild size="sm" variant="ghost"><LocalizedLink href={`${MAILINGS_PATH}/drafts`}>{l('К черновикам', 'To drafts', 'Uz melnrakstiem')}</LocalizedLink></Button>
                    {state.status === 'sending' && state.id && (
                        <Button asChild size="sm" variant="ghost"><LocalizedLink href={`${MAILINGS_PATH}/history?legacyDraft=${encodeURIComponent(state.id)}`}>
                            {l('К сверке', 'Open reconciliation', 'Atvērt saskaņošanu')}
                        </LocalizedLink></Button>
                    )}
                    <SaveAsTemplate draft={draft} />
                    {canTest && <SendTestEmail draft={draft} />}
                </div>
                {copyError && <p role="alert" className="text-xs text-destructive">{copyError}</p>}
            </div>
        );
    }

    return (
        <div className="mailing-draft space-y-2 rounded-md border border-border bg-muted/30 px-3 py-2">
            <div className="flex flex-wrap items-center gap-3">
                <label htmlFor={`${idPrefix}-draft-name`} className="text-sm font-medium">{l('Черновик', 'Draft', 'Melnraksts')}</label>
                <Input id={`${idPrefix}-draft-name`} value={draft.name} maxLength={SAVED_MAIL_LIMITS.name}
                    placeholder={l('Без названия', 'Untitled', 'Bez nosaukuma')} onChange={(e) => draft.setName(e.target.value)}
                    className="h-8 w-full max-w-xs" />
                {indicator && <span aria-live="polite" className={`text-xs ${toneClass}`}>{indicator.text}</span>}
                <Button type="button" size="sm" variant="outline"
                    disabled={state.phase === 'saving' || state.phase === 'empty' || state.phase === 'conflict' || state.phase === 'missing' || (state.phase === 'saved' && !state.dirty)}
                    onClick={() => void draft.save()}>
                    {state.phase === 'error' ? l('Повторить', 'Retry', 'Mēģināt vēlreiz') : l('Сохранить черновик', 'Save draft', 'Saglabāt melnrakstu')}
                </Button>
                {state.id && (
                    <Button asChild size="sm" variant="ghost"><LocalizedLink href={MAILINGS_PATH}>{l('Новая рассылка', 'New mailing', 'Jauna izsūtne')}</LocalizedLink></Button>
                )}
                {state.phase !== 'empty' && <SaveAsTemplate draft={draft} />}
                {canTest && state.phase !== 'empty' && <SendTestEmail draft={draft} />}
            </div>
            {state.phase === 'error' && state.error && (
                <p role="alert" className="text-xs text-destructive">
                    {state.error.error === 'network' || state.error.error === 'internal_error'
                        ? l('Не удалось сохранить: нет связи с сервером.', 'Could not save: no connection to the server.', 'Neizdevās saglabāt: nav savienojuma ar serveri.')
                        : mailErrorMessage(state.error, l)}{' '}
                    {l('Изменения пока только в этой вкладке.', 'The changes are only in this tab so far.', 'Izmaiņas pagaidām ir tikai šajā cilnē.')}
                </p>
            )}
            {state.phase === 'conflict' && (
                <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
                    <p>
                        {l(
                            `Черновик уже изменён в другой вкладке или другим администратором${state.conflict?.updatedByName ? ` (${state.conflict.updatedByName}${state.conflict.updatedAt ? `, ${dateTime(state.conflict.updatedAt)}` : ''})` : ''}. Автосохранение остановлено, ваши правки не сохранены и ничего не перезаписано.`,
                            `The draft was already changed in another tab or by another administrator${state.conflict?.updatedByName ? ` (${state.conflict.updatedByName}${state.conflict.updatedAt ? `, ${dateTime(state.conflict.updatedAt)}` : ''})` : ''}. Autosave stopped; your changes are not saved and nothing was overwritten.`,
                            `Melnraksts jau ir mainīts citā cilnē vai cita administratora${state.conflict?.updatedByName ? ` (${state.conflict.updatedByName}${state.conflict.updatedAt ? `, ${dateTime(state.conflict.updatedAt)}` : ''})` : ''}. Automātiskā saglabāšana apturēta; jūsu izmaiņas nav saglabātas, nekas nav pārrakstīts.`
                        )}
                    </p>
                    <div className="flex flex-wrap gap-2">
                        <ConfirmActionDialog
                            title={l('Открыть сохранённую версию?', 'Open the saved version?', 'Atvērt saglabāto versiju?')}
                            description={l('Ваши несохранённые правки в этой вкладке будут потеряны.', 'Your unsaved changes in this tab will be lost.', 'Jūsu nesaglabātās izmaiņas šajā cilnē tiks zaudētas.')}
                            confirmLabel={l('Открыть сохранённую', 'Open the saved one', 'Atvērt saglabāto')}
                            cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                            onConfirm={draft.openSaved}
                            trigger={<Button type="button" size="sm" variant="outline">{l('Открыть сохранённую версию', 'Open the saved version', 'Atvērt saglabāto versiju')}</Button>}
                        />
                        <Button type="button" size="sm" disabled={copying} onClick={() => void copy()}>
                            {l('Сохранить мои правки как копию', 'Save my changes as a copy', 'Saglabāt manas izmaiņas kā kopiju')}
                        </Button>
                    </div>
                </div>
            )}
            {state.phase === 'missing' && (
                <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
                    <p>{l('Этот черновик удалён. Ваши правки можно сохранить как новый черновик.', 'This draft was deleted. Your changes can be saved as a new draft.', 'Šis melnraksts ir dzēsts. Jūsu izmaiņas var saglabāt kā jaunu melnrakstu.')}</p>
                    <Button type="button" size="sm" disabled={copying} onClick={() => void copy()}>
                        {l('Сохранить как новый черновик', 'Save as a new draft', 'Saglabāt kā jaunu melnrakstu')}
                    </Button>
                </div>
            )}
            {copyError && <p role="alert" className="text-xs text-destructive">{copyError}</p>}
            {copyNotice !== null && <p role="status" className="text-xs">{copyAudienceHint(copyNotice, l)}</p>}
            {state.id && state.phase !== 'conflict' && state.phase !== 'missing' && (
                <p className="text-[11px] text-muted-foreground">
                    {l('Продолжить позже можно из вкладки «Черновики» или по адресу этой страницы.', 'Continue later from the «Drafts» tab or by this page’s address.', 'Turpināt vēlāk var no cilnes «Melnraksti» vai ar šīs lapas adresi.')}
                </p>
            )}
        </div>
    );
}
