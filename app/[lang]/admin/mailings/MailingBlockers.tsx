'use client';

import { Button } from '@/components/ui/button';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { mailErrorMessage, type MailHint } from './editor/mail-editor-model';
import { scheduleErrorText, type Translate } from './scheduled/model';

/** The reasons as the administrator reads them; the same sentence is not repeated. */
export function blockerTexts(blockers: MailHint[], l: Translate): string[] {
    return [...new Set(blockers.map((hint) => (hint.path === undefined ? scheduleErrorText(hint.error, l) : mailErrorMessage(hint, l))))];
}

/**
 * The reasons under a send or schedule button, which points here with aria-describedby. The
 * container stays on the page so that screen readers announce the changes.
 */
export function MailingBlockers({ id, blockers, title }: { id: string; blockers: MailHint[]; title: string }): React.ReactElement {
    const { l } = useAdminLocale();
    return (
        <div id={id} aria-live="polite" className="mailing-blockers text-sm">
            {blockers.length > 0 && (
                <>
                    <p>{title}</p>
                    <ul className="list-disc space-y-1 pl-5">{blockerTexts(blockers, l).map((text) => <li key={text}>{text}</li>)}</ul>
                </>
            )}
        </div>
    );
}

/** A failed count with a way to repeat it. */
export function AudienceCountFailed({ onRetry, text }: { onRetry: () => void; text?: string }): React.ReactElement {
    const { l } = useAdminLocale();
    return (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{text ?? l('Не удалось подсчитать получателей.', 'The recipients could not be counted.', 'Neizdevās saskaitīt saņēmējus.')}</span>
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>{l('Повторить подсчёт', 'Count again', 'Saskaitīt vēlreiz')}</Button>
        </div>
    );
}
