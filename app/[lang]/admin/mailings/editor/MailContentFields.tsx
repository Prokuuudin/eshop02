'use client';

import { Input } from '@/components/ui/input';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MAIL_LIMITS, renderVars } from '@/lib/mailings/document';
import { MailPreviewButton } from '../EmailPreview';
import { MailEditor } from './MailEditor';
import { previewMailHtml, problemBlocks } from './mail-editor-model';
import type { MailDraft } from './useMailDraft';

/** Sample personalisation for the preview (the send fills each recipient's own values). */
export function useSampleMailVars(): Record<string, string> {
    const { l } = useAdminLocale();
    return { first_name: l('Иван', 'John', 'Jānis'), last_name: l('Петров', 'Smith', 'Bērziņš'), email: 'customer@example.com' };
}

/**
 * The shared email editor of both scenarios: subject, preheader, the block editor and one
 * «Предпросмотр» button that opens the letter rendered by the same renderer as the send (type
 * colour, unsubscribe footer of a marketing letter) at desktop or mobile width. `idPrefix` keeps
 * ids unique while both scenarios stay mounted.
 */
export function MailContentFields({ draft, idPrefix, disabled, errorBlock, markProblems = false, accent, unsubscribe }: {
    draft: MailDraft
    idPrefix: string
    disabled: boolean
    errorBlock: number | null
    /** Mark every block that keeps the letter from being sent (the reasons are listed at the send button). */
    markProblems?: boolean
    accent?: string
    unsubscribe: boolean
}): React.ReactElement {
    const { l } = useAdminLocale();
    const sampleVars = useSampleMailVars();
    const subjectId = `${idPrefix}-subject`;
    const preheaderId = `${idPrefix}-preheader`;
    const titleId = `${idPrefix}-content-title`;
    const subjectLength = draft.subject.trim().length;
    const preheaderLength = (draft.doc.preheader ?? '').trim().length;
    // Older letters and templates may still hold {first_name} and the like: the preview fills
    // them with sample values, as the send fills each recipient's own.
    const previewHtml = () => previewMailHtml(draft.docForSend, sampleVars, typeof window === 'undefined' ? '' : window.location.origin, { accent, unsubscribe, assetSrc: draft.images.src });

    return (
        <div className="mail-content space-y-5">
            <div className="space-y-1">
                <label htmlFor={subjectId} className="block text-sm font-medium">{l('Тема письма', 'Email subject', 'E-pasta tēma')}</label>
                <Input id={subjectId} value={draft.subject} maxLength={MAIL_LIMITS.subject + 50} disabled={disabled} aria-invalid={subjectLength > MAIL_LIMITS.subject}
                    onChange={(e) => draft.setSubject(e.target.value)}
                    placeholder={l('Например: Зимний уход для волос', 'For example: Winter hair care', 'Piemēram: Matu kopšana ziemā')} />
                {subjectLength > MAIL_LIMITS.subject * 0.8 && (
                    <p className={`text-right text-[11px] ${subjectLength > MAIL_LIMITS.subject ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>{subjectLength} / {MAIL_LIMITS.subject}</p>
                )}
            </div>
            <div className="space-y-1">
                <label htmlFor={preheaderId} className="block text-sm font-medium">
                    {l('Текст рядом с темой', 'Preview text', 'Teksts blakus tēmai')} <span className="font-normal text-muted-foreground">{l('(необязательно)', '(optional)', '(pēc izvēles)')}</span>
                </label>
                <Input id={preheaderId} value={draft.doc.preheader ?? ''} maxLength={MAIL_LIMITS.preheader + 50} disabled={disabled} aria-invalid={preheaderLength > MAIL_LIMITS.preheader}
                    onChange={(e) => { const preheader = e.target.value; draft.setDoc((current) => ({ ...current, preheader })); }}
                    placeholder={l('Видна в списке писем после темы', 'Shown after the subject in the inbox', 'Redzams vēstuļu sarakstā pēc tēmas')} />
                {preheaderLength > MAIL_LIMITS.preheader * 0.8 && (
                    <p className={`text-right text-[11px] ${preheaderLength > MAIL_LIMITS.preheader ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>{preheaderLength} / {MAIL_LIMITS.preheader}</p>
                )}
            </div>

            <section aria-labelledby={titleId} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 id={titleId} className="text-sm font-medium">{l('Текст письма', 'Letter', 'Vēstule')}</h3>
                    <MailPreviewButton subject={renderVars(draft.subject, sampleVars)} html={previewHtml} />
                </div>
                <MailEditor doc={draft.doc} onChange={draft.setDoc} images={draft.images} disabled={disabled} errorBlock={errorBlock}
                    errorBlocks={markProblems ? problemBlocks(draft.problems) : undefined}
                    imageAlt={draft.imageAlt} onAltEdited={draft.markAltEdited} />
            </section>
        </div>
    );
}
