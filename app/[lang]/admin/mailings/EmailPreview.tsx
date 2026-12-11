'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useAdminLocale } from '@/lib/use-admin-locale';

/**
 * Shows a letter rendered by lib/mailings/render-email.ts — the same function the send route
 * uses — at desktop or mobile width. The HTML is built by that renderer from escaped input only.
 */
export function EmailPreview({ subject, html }: { subject: string; html: string | null }): React.ReactElement {
    const { l } = useAdminLocale();
    const [mobile, setMobile] = useState(false);
    return (
        <div className="mailing-preview space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant={mobile ? 'outline' : 'default'} aria-pressed={!mobile} onClick={() => setMobile(false)}>
                    {l('Компьютер', 'Desktop', 'Dators')}
                </Button>
                <Button type="button" size="sm" variant={mobile ? 'default' : 'outline'} aria-pressed={mobile} onClick={() => setMobile(true)}>
                    {l('Мобильная ширина', 'Mobile width', 'Mobilais platums')}
                </Button>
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
