'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { localizePath, resolveLanguage } from '@/lib/i18n-routing';
import { SAVED_MAIL_LIMITS } from '@/lib/mailings/saved-mail';
import { mailErrorMessage } from '../editor/mail-editor-model';
import { MAILINGS_PATH } from '../mailing-model';
import { MailingsTabs } from '../MailingsTabs';
import { MailingsHelp } from '../MailingsHelp';
import { copyDraftName, duplicateDraft } from '../DraftStatusBar';
import { draftDisplayName, draftStatusLabel, sendingLooksStale, type DraftListItem } from '../draft-model';

type Filter = 'drafts' | 'sent';
const API = '/api/admin/mailings/drafts';

/**
 * «Черновики»: unfinished mailings (status `draft`) and, under «Отправленные», those sent, being
 * sent, sent partly or with an unknown result. Open continues the work in the form
 * (`?draft=<id>`); rename, duplicate and delete use the drafts API with the revision shown here,
 * so a change made meanwhile elsewhere is refused, never overwritten.
 */
export default function DraftsList(): React.ReactElement {
    const { l, locale, language } = useAdminLocale();
    const router = useRouter();
    const [drafts, setDrafts] = useState<DraftListItem[] | null>(null);
    const [loadError, setLoadError] = useState(false);
    const [filter, setFilter] = useState<Filter>('drafts');
    const [busyId, setBusyId] = useState<string | null>(null);
    const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
    const [renaming, setRenaming] = useState<DraftListItem | null>(null);
    const [newName, setNewName] = useState('');
    const [version, setVersion] = useState(0);

    useEffect(() => {
        let cancelled = false;
        fetch(API, { cache: 'no-store' })
            .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() as Promise<{ drafts: DraftListItem[] }>; })
            .then((data) => { if (!cancelled) { setDrafts(data.drafts); setLoadError(false); } })
            .catch(() => { if (!cancelled) setLoadError(true); });
        return () => { cancelled = true; };
    }, [version]);
    const reload = () => setVersion((v) => v + 1);

    const failure = useCallback((error: string) => {
        const text = error === 'draft_conflict'
            ? l('Черновик уже изменён в другом месте. Список обновлён — повторите действие.', 'The draft was changed elsewhere. The list was refreshed — try again.', 'Melnraksts jau ir mainīts citur. Saraksts atjaunots — mēģiniet vēlreiz.')
            : error === 'draft_not_editable'
              ? l('Рассылка сейчас отправляется: изменить или удалить её нельзя.', 'The mailing is being sent: it cannot be changed or deleted.', 'Izsūtne pašlaik tiek sūtīta: to nevar mainīt vai dzēst.')
              : error === 'not_found'
                ? l('Черновик уже удалён.', 'The draft was already deleted.', 'Melnraksts jau ir dzēsts.')
                : mailErrorMessage({ error: error === 'attachment_not_found' ? 'asset_not_found' : error }, l);
        setMessage({ tone: 'error', text });
        reload();
    }, [l]);

    const mutate = async (draft: DraftListItem, method: 'PATCH' | 'DELETE', body: Record<string, unknown>): Promise<boolean> => {
        setBusyId(draft.id);
        setMessage(null);
        try {
            const res = await fetch(`${API}/${encodeURIComponent(draft.id)}`, {
                method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: draft.revision, ...body }),
            });
            const data = await res.json().catch(() => ({})) as { error?: unknown };
            if (!res.ok) {
                failure(typeof data.error === 'string' ? data.error : 'internal_error');
                return false;
            }
            reload();
            return true;
        } catch {
            failure('network');
            return false;
        } finally {
            setBusyId(null);
        }
    };

    const rename = async () => {
        if (!renaming) return;
        if (await mutate(renaming, 'PATCH', { name: newName.trim() })) setRenaming(null);
    };
    const remove = async (draft: DraftListItem) => {
        if (await mutate(draft, 'DELETE', {})) setMessage({ tone: 'ok', text: l('Черновик удалён.', 'The draft was deleted.', 'Melnraksts ir dzēsts.') });
    };
    const duplicate = async (draft: DraftListItem) => {
        setBusyId(draft.id);
        setMessage(null);
        const result = await duplicateDraft(draft.id, copyDraftName(draft.name, l));
        setBusyId(null);
        if ('error' in result) { failure(result.error); return; }
        router.push(localizePath(`${MAILINGS_PATH}?draft=${encodeURIComponent(result.id)}`, resolveLanguage(language)));
    };

    const isDraft = (d: DraftListItem) => d.status === 'draft';
    const shown = (drafts ?? []).filter((d) => (filter === 'drafts' ? isDraft(d) : !isDraft(d)));
    const counts = { drafts: (drafts ?? []).filter(isDraft).length, sent: (drafts ?? []).filter((d) => !isDraft(d)).length };
    const dateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : '—');
    const scenarioLabel = (d: DraftListItem) => (d.scenario === 'marketing'
        ? l('Рекламная рассылка', 'Marketing mailing', 'Reklāmas izsūtne')
        : l('Служебное уведомление', 'Service notification', 'Servisa paziņojums'));
    const statusClass = (d: DraftListItem) => (d.status === 'sent'
        ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200'
        : d.status === 'draft' ? 'bg-muted text-muted-foreground' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200');

    return (
        <main className="mailing-drafts w-full space-y-6 py-4 text-foreground">
            <div>
                <h1 className="text-3xl font-bold">{l('Рассылки', 'Mailings', 'Izsūtnes')}</h1>
                <MailingsTabs current="drafts" />
                <MailingsHelp />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
                <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
                    <TabsList aria-label={l('Фильтр', 'Filter', 'Filtrs')}>
                        <TabsTrigger value="drafts">{l('Черновики', 'Drafts', 'Melnraksti')} ({counts.drafts})</TabsTrigger>
                        <TabsTrigger value="sent">{l('Отправленные', 'Sent', 'Nosūtītie')} ({counts.sent})</TabsTrigger>
                    </TabsList>
                </Tabs>
                <Button asChild size="sm"><LocalizedLink href={MAILINGS_PATH}>{l('Новая рассылка', 'New mailing', 'Jauna izsūtne')}</LocalizedLink></Button>
            </div>
            <p className="text-xs text-muted-foreground">
                {filter === 'drafts'
                    ? l('Незавершённые рассылки сохраняются автоматически. Откройте черновик, чтобы продолжить работу и отправить его.', 'Unfinished mailings are saved automatically. Open a draft to continue and send it.', 'Nepabeigtas izsūtnes tiek saglabātas automātiski. Atveriet melnrakstu, lai turpinātu darbu un to nosūtītu.')
                    : l('Отправленные, отправляемые и рассылки с неполным или неизвестным результатом. Их можно открыть для просмотра, скопировать или удалить; отправить повторно — только копию.', 'Sent mailings, those being sent and those with a partial or unknown result. They can be viewed, copied or deleted; only a copy can be sent again.', 'Nosūtītās, sūtāmās un izsūtnes ar daļēju vai nezināmu rezultātu. Tās var apskatīt, kopēt vai dzēst; atkārtoti nosūtīt var tikai kopiju.')}
            </p>

            {message && (
                <p role={message.tone === 'error' ? 'alert' : 'status'} className={`text-sm ${message.tone === 'error' ? 'text-destructive' : 'text-green-700 dark:text-green-400'}`}>{message.text}</p>
            )}

            {loadError ? (
                <p role="alert" className="text-sm text-destructive">
                    {l('Не удалось загрузить черновики.', 'Could not load the drafts.', 'Neizdevās ielādēt melnrakstus.')}{' '}
                    <Button type="button" variant="link" className="h-auto p-0" onClick={reload}>{l('Повторить', 'Retry', 'Mēģināt vēlreiz')}</Button>
                </p>
            ) : drafts === null ? (
                <p className="text-sm text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>
            ) : shown.length === 0 ? (
                <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                    {filter === 'drafts' ? l('Черновиков нет.', 'No drafts.', 'Melnrakstu nav.') : l('Отправленных рассылок нет.', 'No sent mailings.', 'Nosūtītu izsūtņu nav.')}
                </p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {shown.map((d) => {
                        const stale = sendingLooksStale(d.status, d.updatedAt);
                        const editable = d.status === 'draft';
                        const sending = d.status === 'sending';
                        return (
                            <li key={d.id} className="mailing-drafts__item flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                                <div className="min-w-0 flex-1 space-y-1">
                                    <LocalizedLink href={`${MAILINGS_PATH}?draft=${encodeURIComponent(d.id)}`} className="block truncate font-medium hover:underline">
                                        {draftDisplayName(d.name, l)}
                                    </LocalizedLink>
                                    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                        <span className={`rounded-full px-2 py-0.5 font-medium ${statusClass(d)}`}>{draftStatusLabel(d.status, l, stale)}</span>
                                        <span>{scenarioLabel(d)}</span>
                                        <span>{l('изменил', 'changed by', 'mainīja')} {d.updatedByName}, {dateTime(d.updatedAt)}</span>
                                        {d.sentAt && <span>{l('отправлено', 'sent', 'nosūtīts')} {dateTime(d.sentAt)}</span>}
                                    </p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <Button asChild size="sm" variant="outline">
                                        <LocalizedLink href={`${MAILINGS_PATH}?draft=${encodeURIComponent(d.id)}`}>{editable ? l('Открыть', 'Open', 'Atvērt') : l('Посмотреть', 'View', 'Skatīt')}</LocalizedLink>
                                    </Button>
                                    <Button type="button" size="sm" variant="outline" disabled={busyId === d.id || sending}
                                        onClick={() => { setRenaming(d); setNewName(d.name); }}>
                                        {l('Переименовать', 'Rename', 'Pārdēvēt')}
                                    </Button>
                                    <Button type="button" size="sm" variant="outline" disabled={busyId === d.id || (sending && !stale)} onClick={() => void duplicate(d)}>
                                        {l('Дублировать', 'Duplicate', 'Dublēt')}
                                    </Button>
                                    <ConfirmActionDialog
                                        title={l('Удалить черновик?', 'Delete the draft?', 'Dzēst melnrakstu?')}
                                        description={l(
                                            `«${draftDisplayName(d.name, l)}» будет удалён без возможности восстановления. Отправленные письма и карточки в кабинетах клиентов не затрагиваются.`,
                                            `«${draftDisplayName(d.name, l)}» will be deleted permanently. Letters already sent and cards in client accounts are not affected.`,
                                            `«${draftDisplayName(d.name, l)}» tiks dzēsts neatgriezeniski. Jau nosūtītās vēstules un kartītes klientu kontos netiek skartas.`
                                        )}
                                        confirmLabel={l('Удалить', 'Delete', 'Dzēst')}
                                        cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                                        onConfirm={() => void remove(d)}
                                        trigger={<Button type="button" size="sm" variant="ghost" className="text-destructive" disabled={busyId === d.id || sending}>{l('Удалить', 'Delete', 'Dzēst')}</Button>}
                                    />
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            <Dialog open={renaming !== null} onOpenChange={(open) => { if (!open) setRenaming(null); }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{l('Переименовать черновик', 'Rename the draft', 'Pārdēvēt melnrakstu')}</DialogTitle>
                        <DialogDescription>{l('Название видно только сотрудникам.', 'The name is visible to staff only.', 'Nosaukums redzams tikai darbiniekiem.')}</DialogDescription>
                    </DialogHeader>
                    <Input value={newName} maxLength={SAVED_MAIL_LIMITS.name} placeholder={l('Без названия', 'Untitled', 'Bez nosaukuma')}
                        aria-label={l('Название', 'Name', 'Nosaukums')} onChange={(e) => setNewName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void rename(); }} />
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setRenaming(null)}>{l('Отмена', 'Cancel', 'Atcelt')}</Button>
                        <Button disabled={busyId !== null} onClick={() => void rename()}>{l('Сохранить', 'Save', 'Saglabāt')}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </main>
    );
}
