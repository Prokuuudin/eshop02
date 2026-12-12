'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { SAVED_MAIL_LIMITS, templateContentFromDraft, templateKindOfScenario } from '@/lib/mailings/saved-mail';
import { MAILINGS_PATH } from './mailing-model';
import { templateErrorMessage } from './template-model';
import type { DraftPersistence } from './useDraftPersistence';

/**
 * «Сохранить как шаблон» (stage 4c): the letter, its type and the account card of the current
 * form or draft (sent ones too) become a new template — never recipients, a channel or
 * attachments. Creating a template sends nothing.
 */
export function SaveAsTemplate({ draft }: { draft: DraftPersistence }): React.ReactElement {
    const { l } = useAdminLocale();
    const [open, setOpen] = useState(false);
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [created, setCreated] = useState<string | null>(null);

    const start = () => {
        setName(draft.name.trim());
        setError(null);
        setCreated(null);
        setOpen(true);
    };
    const save = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch('/api/admin/mailings/templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name.trim(), kind: templateKindOfScenario(draft.scenario), content: templateContentFromDraft(draft.content) }),
            });
            const data = await res.json().catch(() => ({})) as { id?: unknown; error?: unknown; path?: unknown; reason?: unknown };
            if (res.ok && typeof data.id === 'string') {
                setCreated(data.id);
                return;
            }
            setError(templateErrorMessage({ error: typeof data.error === 'string' ? data.error : 'internal_error', path: typeof data.path === 'string' ? data.path : undefined, reason: typeof data.reason === 'string' ? data.reason : undefined }, l));
        } catch {
            setError(templateErrorMessage({ error: 'network' }, l));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Button type="button" size="sm" variant="ghost" onClick={start}>{l('Сохранить как шаблон', 'Save as template', 'Saglabāt kā veidni')}</Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{l('Сохранить как шаблон', 'Save as template', 'Saglabāt kā veidni')}</DialogTitle>
                        <DialogDescription>
                            {l(
                                'В шаблон попадут тема, текст рядом с темой, письмо, тип сообщения и карточка кабинета. Получатели, канал и вложения не сохраняются. Ничего не отправляется.',
                                'The template keeps the subject, the preview text, the letter, the message type and the account card. Recipients, the channel and attachments are not kept. Nothing is sent.',
                                'Veidnē tiek saglabāta tēma, teksts blakus tēmai, vēstule, ziņas tips un konta kartīte. Saņēmēji, kanāls un pielikumi netiek saglabāti. Nekas netiek nosūtīts.'
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    {created ? (
                        <p role="status" className="text-sm text-green-700 dark:text-green-400">
                            {l('Шаблон сохранён.', 'The template is saved.', 'Veidne ir saglabāta.')}{' '}
                            <LocalizedLink href={`${MAILINGS_PATH}/templates/${encodeURIComponent(created)}`} target="_blank" className="underline">
                                {l('Открыть шаблон', 'Open the template', 'Atvērt veidni')}
                            </LocalizedLink>
                        </p>
                    ) : (
                        <Input value={name} maxLength={SAVED_MAIL_LIMITS.name} placeholder={l('Название шаблона', 'Template name', 'Veidnes nosaukums')}
                            aria-label={l('Название шаблона', 'Template name', 'Veidnes nosaukums')} onChange={(e) => setName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void save(); }} />
                    )}
                    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setOpen(false)}>{created ? l('Закрыть', 'Close', 'Aizvērt') : l('Отмена', 'Cancel', 'Atcelt')}</Button>
                        {!created && <Button disabled={busy} onClick={() => void save()}>{l('Сохранить шаблон', 'Save template', 'Saglabāt veidni')}</Button>}
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
