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
import { renderVars, type MailDocument } from '@/lib/mailings/document';
import { SAVED_MAIL_LIMITS, type MailTemplateContent, type MailTemplateKind } from '@/lib/mailings/saved-mail';
import { previewMailHtml } from '../editor/mail-editor-model';
import { useSampleMailVars } from '../editor/MailContentFields';
import { EmailPreview } from '../EmailPreview';
import { AccountCardPreview } from '../AccountCardFields';
import { cardHasContent } from '../account-send-model';
import { MAILINGS_PATH } from '../mailing-model';
import { MailingsTabs } from '../MailingsTabs';
import { MailingsHelp } from '../MailingsHelp';
import { copyDraftName, draftDisplayName } from '../draft-model';
import { templateErrorMessage, templateKindLabel, templatePreviewOptions, type TemplateListItem } from '../template-model';

type Filter = 'all' | MailTemplateKind;
const API = '/api/admin/mailings/templates';

/** The letter and the card of a template, rendered as the send would render them. */
function TemplatePreview({ item, content }: { item: TemplateListItem; content: MailTemplateContent }): React.ReactElement {
    const { l } = useAdminLocale();
    const vars = useSampleMailVars();
    const doc = content.document as MailDocument;
    const html = previewMailHtml(doc, vars, typeof window === 'undefined' ? '' : window.location.origin, templatePreviewOptions(item.kind, content.type));
    return (
        <div className="space-y-4">
            <EmailPreview subject={renderVars(content.subject, vars)} html={html} />
            {cardHasContent(content.card) && (
                <div className="space-y-1">
                    <p className="text-sm font-medium">{l('Карточка в личном кабинете', 'Card in the personal account', 'Kartīte personīgajā kontā')}</p>
                    <AccountCardPreview card={content.card} type={content.type} attachments={[]} />
                </div>
            )}
        </div>
    );
}

/**
 * «Шаблоны»: reusable letters of the mailings centre (stage 4c). Preview, «Создать рассылку» (a new
 * mailing with a copy of the content), edit, rename, duplicate and delete — the last three with the
 * revision shown here, so a change made meanwhile elsewhere is refused, never overwritten. Nothing
 * here sends anything. System email templates are a separate list and are not shown.
 */
export default function TemplatesList({ editableKinds, sendableKinds }: {
    editableKinds: MailTemplateKind[]
    sendableKinds: MailTemplateKind[]
}): React.ReactElement {
    const { l, locale, language } = useAdminLocale();
    const router = useRouter();
    const [templates, setTemplates] = useState<TemplateListItem[] | null>(null);
    const [loadError, setLoadError] = useState(false);
    const [filter, setFilter] = useState<Filter>('all');
    const [busyId, setBusyId] = useState<string | null>(null);
    const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
    const [renaming, setRenaming] = useState<TemplateListItem | null>(null);
    const [newName, setNewName] = useState('');
    const [previewing, setPreviewing] = useState<{ item: TemplateListItem; content: MailTemplateContent | null; error: boolean } | null>(null);
    const [version, setVersion] = useState(0);

    useEffect(() => {
        let cancelled = false;
        fetch(API, { cache: 'no-store' })
            .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() as Promise<{ templates: TemplateListItem[] }>; })
            .then((data) => { if (!cancelled) { setTemplates(data.templates); setLoadError(false); } })
            .catch(() => { if (!cancelled) setLoadError(true); });
        return () => { cancelled = true; };
    }, [version]);
    const reload = () => setVersion((v) => v + 1);

    const failure = useCallback((error: string) => {
        setMessage({ tone: 'error', text: templateErrorMessage({ error }, l) });
        setVersion((v) => v + 1);
    }, [l]);

    const mutate = async (item: TemplateListItem, method: 'PATCH' | 'DELETE', body: Record<string, unknown>): Promise<boolean> => {
        setBusyId(item.id);
        setMessage(null);
        try {
            const res = await fetch(`${API}/${encodeURIComponent(item.id)}`, {
                method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: item.revision, ...body }),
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
    const remove = async (item: TemplateListItem) => {
        if (await mutate(item, 'DELETE', {})) setMessage({ tone: 'ok', text: l('Шаблон удалён. Рассылки, созданные из него, не изменились.', 'The template was deleted. Mailings made from it did not change.', 'Veidne ir dzēsta. No tās izveidotās izsūtnes nav mainījušās.') });
    };
    const duplicate = async (item: TemplateListItem) => {
        setBusyId(item.id);
        setMessage(null);
        try {
            const res = await fetch(`${API}/${encodeURIComponent(item.id)}/duplicate`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: copyDraftName(item.name, l) }),
            });
            const data = await res.json().catch(() => ({})) as { id?: unknown; error?: unknown };
            if (!res.ok || typeof data.id !== 'string') { failure(typeof data.error === 'string' ? data.error : 'internal_error'); return; }
            router.push(localizePath(`${MAILINGS_PATH}/templates/${encodeURIComponent(data.id)}`, resolveLanguage(language)));
        } catch {
            failure('network');
        } finally {
            setBusyId(null);
        }
    };
    const preview = async (item: TemplateListItem) => {
        setPreviewing({ item, content: null, error: false });
        try {
            const res = await fetch(`${API}/${encodeURIComponent(item.id)}`, { cache: 'no-store' });
            const data = await res.json().catch(() => ({})) as { template?: { content?: MailTemplateContent } };
            if (!res.ok || !data.template?.content) throw new Error('unreadable');
            setPreviewing({ item, content: data.template.content, error: false });
        } catch {
            setPreviewing({ item, content: null, error: true });
        }
    };

    const shown = (templates ?? []).filter((t) => filter === 'all' || t.kind === filter);
    const count = (kind: Filter) => (templates ?? []).filter((t) => kind === 'all' || t.kind === kind).length;
    const dateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : '—');
    const mailingHref = (item: TemplateListItem) => `${MAILINGS_PATH}?template=${encodeURIComponent(item.id)}`;
    const editHref = (item: TemplateListItem) => `${MAILINGS_PATH}/templates/${encodeURIComponent(item.id)}`;

    return (
        <main className="mailing-templates w-full space-y-6 py-4 text-foreground">
            <div>
                <h1 className="text-3xl font-bold">{l('Рассылки', 'Mailings', 'Izsūtnes')}</h1>
                <MailingsTabs current="templates" />
                <MailingsHelp />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
                <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
                    <TabsList aria-label={l('Фильтр', 'Filter', 'Filtrs')}>
                        <TabsTrigger value="all">{l('Все', 'All', 'Visas')} ({count('all')})</TabsTrigger>
                        <TabsTrigger value="marketing">{l('Рекламные', 'Marketing', 'Reklāmas')} ({count('marketing')})</TabsTrigger>
                        <TabsTrigger value="service">{l('Служебные', 'Service', 'Servisa')} ({count('service')})</TabsTrigger>
                    </TabsList>
                </Tabs>
                <div className="flex flex-wrap gap-2">
                    {editableKinds.includes('marketing') && (
                        <Button asChild size="sm"><LocalizedLink href={`${MAILINGS_PATH}/templates/new?kind=marketing`}>{l('Новый рекламный шаблон', 'New marketing template', 'Jauna reklāmas veidne')}</LocalizedLink></Button>
                    )}
                    {editableKinds.includes('service') && (
                        <Button asChild size="sm" variant="outline"><LocalizedLink href={`${MAILINGS_PATH}/templates/new?kind=service`}>{l('Новый служебный шаблон', 'New service template', 'Jauna servisa veidne')}</LocalizedLink></Button>
                    )}
                </div>
            </div>
            <p className="text-xs text-muted-foreground">
                {l(
                    'Шаблон — готовое письмо для повторного использования: тема, текст, изображения, тип и карточка кабинета, без получателей и вложений. «Создать рассылку» открывает новую рассылку с копией шаблона: последующие изменения или удаление шаблона её не затронут. Операции с шаблонами ничего не отправляют.',
                    'A template is a ready letter to reuse: subject, text, images, type and the account card, without recipients or attachments. «Create a mailing» opens a new mailing with a copy of the template: later changes to the template or its deletion do not affect it. Template operations send nothing.',
                    'Veidne ir gatava vēstule atkārtotai izmantošanai: tēma, teksts, attēli, tips un konta kartīte, bez saņēmējiem un pielikumiem. «Izveidot izsūtni» atver jaunu izsūtni ar veidnes kopiju: vēlākas veidnes izmaiņas vai dzēšana to neietekmē. Darbības ar veidnēm neko nesūta.'
                )}
            </p>

            {message && (
                <p role={message.tone === 'error' ? 'alert' : 'status'} className={`text-sm ${message.tone === 'error' ? 'text-destructive' : 'text-green-700 dark:text-green-400'}`}>{message.text}</p>
            )}

            {loadError ? (
                <p role="alert" className="text-sm text-destructive">
                    {l('Не удалось загрузить шаблоны.', 'Could not load the templates.', 'Neizdevās ielādēt veidnes.')}{' '}
                    <Button type="button" variant="link" className="h-auto p-0" onClick={reload}>{l('Повторить', 'Retry', 'Mēģināt vēlreiz')}</Button>
                </p>
            ) : templates === null ? (
                <p className="text-sm text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>
            ) : shown.length === 0 ? (
                <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                    {l('Шаблонов нет. Создайте новый или сохраните письмо как шаблон из формы рассылки.', 'No templates. Create one or save a letter as a template from the mailing form.', 'Veidņu nav. Izveidojiet jaunu vai saglabājiet vēstuli kā veidni izsūtnes formā.')}
                </p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {shown.map((t) => {
                        const editable = editableKinds.includes(t.kind);
                        return (
                            <li key={t.id} className="mailing-templates__item flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                                <div className="min-w-0 flex-1 space-y-1">
                                    <LocalizedLink href={editHref(t)} className="block truncate font-medium hover:underline">{draftDisplayName(t.name, l)}</LocalizedLink>
                                    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                        <span className="rounded-full bg-muted px-2 py-0.5 font-medium">{t.kind === 'marketing' ? l('Рекламный', 'Marketing', 'Reklāmas') : l('Служебный', 'Service', 'Servisa')}</span>
                                        <span>{l('автор', 'author', 'autors')} {t.createdByName}</span>
                                        <span>{l('изменил', 'changed by', 'mainīja')} {t.updatedByName}, {dateTime(t.updatedAt)}</span>
                                    </p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <Button type="button" size="sm" variant="outline" onClick={() => void preview(t)}>{l('Предпросмотр', 'Preview', 'Priekšskatījums')}</Button>
                                    {sendableKinds.includes(t.kind) && (
                                        <Button asChild size="sm"><LocalizedLink href={mailingHref(t)}>{l('Создать рассылку', 'Create a mailing', 'Izveidot izsūtni')}</LocalizedLink></Button>
                                    )}
                                    <Button asChild size="sm" variant="outline">
                                        <LocalizedLink href={editHref(t)}>{editable ? l('Редактировать', 'Edit', 'Rediģēt') : l('Посмотреть', 'View', 'Skatīt')}</LocalizedLink>
                                    </Button>
                                    {editable && (
                                        <>
                                            <Button type="button" size="sm" variant="outline" disabled={busyId === t.id} onClick={() => { setRenaming(t); setNewName(t.name); }}>
                                                {l('Переименовать', 'Rename', 'Pārdēvēt')}
                                            </Button>
                                            <Button type="button" size="sm" variant="outline" disabled={busyId === t.id} onClick={() => void duplicate(t)}>
                                                {l('Дублировать', 'Duplicate', 'Dublēt')}
                                            </Button>
                                            <ConfirmActionDialog
                                                title={l('Удалить шаблон?', 'Delete the template?', 'Dzēst veidni?')}
                                                description={l(
                                                    `«${draftDisplayName(t.name, l)}» будет удалён без возможности восстановления. Рассылки и черновики, созданные из него, не изменятся.`,
                                                    `«${draftDisplayName(t.name, l)}» will be deleted permanently. Mailings and drafts made from it do not change.`,
                                                    `«${draftDisplayName(t.name, l)}» tiks dzēsta neatgriezeniski. No tās izveidotās izsūtnes un melnraksti nemainīsies.`
                                                )}
                                                confirmLabel={l('Удалить', 'Delete', 'Dzēst')}
                                                cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                                                onConfirm={() => void remove(t)}
                                                trigger={<Button type="button" size="sm" variant="ghost" className="text-destructive" disabled={busyId === t.id}>{l('Удалить', 'Delete', 'Dzēst')}</Button>}
                                            />
                                        </>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            <Dialog open={renaming !== null} onOpenChange={(open) => { if (!open) setRenaming(null); }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{l('Переименовать шаблон', 'Rename the template', 'Pārdēvēt veidni')}</DialogTitle>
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

            <Dialog open={previewing !== null} onOpenChange={(open) => { if (!open) setPreviewing(null); }}>
                <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
                    <DialogHeader>
                        <DialogTitle>{previewing ? draftDisplayName(previewing.item.name, l) : ''}</DialogTitle>
                        <DialogDescription>
                            {previewing ? `${templateKindLabel(previewing.item.kind, previewing.content?.type ?? '', l)} · ` : ''}
                            {l('Предпросмотр с примером данных получателя. Ничего не отправляется.', 'Preview with sample recipient data. Nothing is sent.', 'Priekšskatījums ar saņēmēja datu piemēru. Nekas netiek nosūtīts.')}
                        </DialogDescription>
                    </DialogHeader>
                    {previewing?.error ? (
                        <p role="alert" className="text-sm text-destructive">{l('Не удалось загрузить шаблон.', 'Could not load the template.', 'Neizdevās ielādēt veidni.')}</p>
                    ) : previewing?.content ? (
                        <TemplatePreview item={previewing.item} content={previewing.content} />
                    ) : (
                        <p className="text-sm text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>
                    )}
                    <DialogFooter>
                        {previewing && sendableKinds.includes(previewing.item.kind) && (
                            <Button asChild><LocalizedLink href={mailingHref(previewing.item)}>{l('Создать рассылку', 'Create a mailing', 'Izveidot izsūtni')}</LocalizedLink></Button>
                        )}
                        <Button variant="outline" onClick={() => setPreviewing(null)}>{l('Закрыть', 'Close', 'Aizvērt')}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </main>
    );
}
