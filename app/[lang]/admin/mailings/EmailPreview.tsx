'use client';

import { useState } from 'react';
import { Eye, Monitor, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAdminLocale } from '@/lib/use-admin-locale';

/**
 * Shows a letter rendered by lib/mailings/render-email.ts — the same function the send route
 * uses — at desktop or mobile width. The HTML is built by that renderer from escaped input only.
 */
export function EmailPreview({ subject, html }: { subject: string; html: string | null }): React.ReactElement {
    const { l } = useAdminLocale();
    const [mobile, setMobile] = useState(false);
    const width = (value: boolean, label: string, Icon: typeof Monitor) => (
        <Button type="button" size="sm" variant={mobile === value ? 'secondary' : 'ghost'} aria-pressed={mobile === value} onClick={() => setMobile(value)}
            className="h-8 gap-1 px-3">
            <Icon className="h-4 w-4" aria-hidden />{label}
        </Button>
    );
    return (
        <div className="mailing-preview space-y-2">
            <div role="group" aria-label={l('Ширина предпросмотра', 'Preview width', 'Priekšskatījuma platums')} className="inline-flex rounded-md border border-border p-0.5">
                {width(false, l('Компьютер', 'Desktop', 'Dators'), Monitor)}
                {width(true, l('Телефон', 'Mobile', 'Tālrunis'), Smartphone)}
            </div>
            <div className={`mailing-preview__frame mx-auto w-full rounded-lg border border-border bg-white p-2 text-[#111827] ${mobile ? 'max-w-[360px]' : 'max-w-[600px]'}`}>
                <p className="mailing-preview__subject border-b border-border px-2 pb-2 text-xs text-muted-foreground">
                    {l('Тема:', 'Subject:', 'Tēma:')} <span className="text-[#111827]">{subject || '—'}</span>
                </p>
                {html ? (
                    <div className="mailing-preview__body" dangerouslySetInnerHTML={{ __html: html }} />
                ) : (
                    <p className="p-4 text-sm text-muted-foreground">
                        {l('Введите текст письма в редакторе', 'Enter the email text in the editor', 'Ievadiet e-pasta tekstu redaktorā')}
                    </p>
                )}
            </div>
        </div>
    );
}

/** One «Предпросмотр» button: the letter opens in a dialog, rendered only while it is open. */
export function MailPreviewButton({ subject, html }: { subject: string; html: () => string | null }): React.ReactElement {
    const { l } = useAdminLocale();
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
                <Eye className="mr-1 h-4 w-4" aria-hidden />{l('Предпросмотр', 'Preview', 'Priekšskatījums')}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="mailing-preview-dialog max-h-[92vh] w-[calc(100vw-1rem)] max-w-3xl overflow-y-auto p-3 sm:p-6">
                    <DialogHeader>
                        <DialogTitle>{l('Предпросмотр письма', 'Letter preview', 'Vēstules priekšskatījums')}</DialogTitle>
                        <DialogDescription>{l('Данные получателя — пример.', 'Recipient data is a sample.', 'Saņēmēja dati ir paraugs.')}</DialogDescription>
                    </DialogHeader>
                    {open && <EmailPreview subject={subject} html={html()} />}
                </DialogContent>
            </Dialog>
        </>
    );
}
