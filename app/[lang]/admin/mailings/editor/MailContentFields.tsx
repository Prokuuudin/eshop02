'use client';

import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MAIL_LIMITS, renderVars } from '@/lib/mailings/document';
import { EmailPreview } from '../EmailPreview';
import { MailEditor } from './MailEditor';
import { MAIL_VARIABLES, previewMailHtml } from './mail-editor-model';
import type { MailDraft } from './useMailDraft';

/** Sample personalisation for the preview (the send fills each recipient's own values). */
export function useSampleMailVars(): Record<string, string> {
    const { l } = useAdminLocale();
    return { first_name: l('Иван', 'John', 'Jānis'), last_name: l('Петров', 'Smith', 'Bērziņš'), email: 'customer@example.com' };
}

/**
 * The shared email editor of both scenarios: subject with variables, preheader, the block editor
 * and the preview rendered by the same renderer as the send (type colour, unsubscribe footer of a
 * marketing letter). `idPrefix` keeps ids unique while both scenarios stay mounted.
 */
export function MailContentFields({ draft, idPrefix, disabled, errorBlock, accent, unsubscribe }: {
    draft: MailDraft
    idPrefix: string
    disabled: boolean
    errorBlock: number | null
    accent?: string
    unsubscribe: boolean
}): React.ReactElement {
    const { l } = useAdminLocale();
    const sampleVars = useSampleMailVars();
    const example = l('Здравствуйте, {first_name} {last_name}! Ваш адрес — {email}.', 'Hello, {first_name} {last_name}! Your address is {email}.', 'Sveiki, {first_name} {last_name}! Jūsu adrese ir {email}.');
    const subjectId = `${idPrefix}-subject`;
    const preheaderId = `${idPrefix}-preheader`;
    const titleId = `${idPrefix}-content-title`;
    const subjectLength = draft.subject.trim().length;
    const preheaderLength = (draft.doc.preheader ?? '').trim().length;
    const previewHtml = previewMailHtml(draft.docForSend, sampleVars, typeof window === 'undefined' ? '' : window.location.origin, { accent, unsubscribe, assetSrc: draft.images.src });

    return (
        <div className="mail-content space-y-5">
            <div className="space-y-1">
                <div className="flex flex-wrap items-end justify-between gap-2">
                    <label htmlFor={subjectId} className="block text-sm font-medium">{l('Тема письма', 'Email subject', 'E-pasta tēma')}</label>
                    <div className="w-44">
                        <Select value="" disabled={disabled} onValueChange={(variable) => draft.setSubject(`${draft.subject}${draft.subject && !draft.subject.endsWith(' ') ? ' ' : ''}${variable}`)}>
                            <SelectTrigger className="h-8 text-xs" aria-label={l('Вставить переменную в тему', 'Insert a variable into the subject', 'Ievietot mainīgo tēmā')}>
                                <SelectValue placeholder={l('Вставить переменную', 'Insert a variable', 'Ievietot mainīgo')} />
                            </SelectTrigger>
                            <SelectContent onCloseAutoFocus={(event) => { event.preventDefault(); document.getElementById(subjectId)?.focus(); }}>
                                {MAIL_VARIABLES.map((variable) => <SelectItem key={variable} value={variable}>{variable}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>
                </div>
                <Input id={subjectId} value={draft.subject} maxLength={MAIL_LIMITS.subject + 50} disabled={disabled} aria-invalid={subjectLength > MAIL_LIMITS.subject}
                    onChange={(e) => draft.setSubject(e.target.value)}
                    placeholder={l('Например: Привет, {first_name}! Специальное предложение для вас', 'For example: Hi, {first_name}! A special offer for you', 'Piemēram: Sveiki, {first_name}! Īpašs piedāvājums jums')} />
                <p className={`text-right text-[11px] ${subjectLength > MAIL_LIMITS.subject ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>{subjectLength} / {MAIL_LIMITS.subject}</p>
            </div>
            <div className="space-y-1">
                <label htmlFor={preheaderId} className="block text-sm font-medium">{l('Текст рядом с темой (необязательно)', 'Preview text next to the subject (optional)', 'Teksts blakus tēmai (pēc izvēles)')}</label>
                <Input id={preheaderId} value={draft.doc.preheader ?? ''} maxLength={MAIL_LIMITS.preheader + 50} disabled={disabled} aria-invalid={preheaderLength > MAIL_LIMITS.preheader}
                    onChange={(e) => { const preheader = e.target.value; draft.setDoc((current) => ({ ...current, preheader })); }}
                    placeholder={l('Короткая фраза, которую почтовая программа покажет в списке писем', 'A short line the mail program shows in the message list', 'Īsa frāze, ko pasta programma parāda vēstuļu sarakstā')} />
                <p className={`text-right text-[11px] ${preheaderLength > MAIL_LIMITS.preheader ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>{preheaderLength} / {MAIL_LIMITS.preheader}</p>
            </div>

            <section aria-labelledby={titleId} className="space-y-2">
                <h3 id={titleId} className="text-sm font-medium">{l('Содержимое письма', 'Letter content', 'Vēstules saturs')}</h3>
                <p className="text-xs text-muted-foreground">
                    {l(
                        'Соберите письмо из блоков: текст с форматированием, изображения и баннеры, кнопки, разделители. Порядок меняется стрелками или перетаскиванием за значок слева. Изображения — JPEG или PNG до 1 МБ, загруженные один раз можно использовать снова. Переменные {first_name}, {last_name}, {email} в теме и тексте заменяются данными получателя.',
                        'Build the letter from blocks: formatted text, images and banners, buttons, dividers. Change the order with the arrows or by dragging the handle on the left. Images are JPEG or PNG up to 1 MB; an uploaded image can be reused. The variables {first_name}, {last_name}, {email} in the subject and text are replaced with each recipient’s data.',
                        'Veidojiet vēstuli no blokiem: formatēts teksts, attēli un baneri, pogas, atdalītāji. Secību maina ar bultiņām vai velkot aiz ikonas kreisajā pusē. Attēli — JPEG vai PNG līdz 1 MB; augšupielādētu attēlu var izmantot atkārtoti. Mainīgie {first_name}, {last_name}, {email} tēmā un tekstā tiek aizstāti ar saņēmēja datiem.'
                    )}
                </p>
                <MailEditor doc={draft.doc} onChange={draft.setDoc} images={draft.images} disabled={disabled} errorBlock={errorBlock} />
            </section>

            <section aria-label={l('Предпросмотр письма', 'Letter preview', 'Vēstules priekšskatījums')} className="space-y-1">
                <p className="text-sm font-medium">{l('Предпросмотр письма', 'Letter preview', 'Vēstules priekšskatījums')}</p>
                <div className="space-y-1 rounded-md border border-border bg-muted/30 p-3 text-xs">
                    <p className="font-medium">{l('Как заменяются переменные', 'How variables are filled in', 'Kā tiek aizstāti mainīgie')}</p>
                    <p>{l('В редакторе', 'In the editor', 'Redaktorā')}{' · '}<code className="break-words">{example}</code></p>
                    <p>{l('В письме (пример)', 'In the email (example)', 'Vēstulē (piemērs)')}{' · '}{renderVars(example, sampleVars)}</p>
                    <p className="text-muted-foreground">{l('Переменные работают в теме, строке рядом с темой и тексте письма.', 'Variables work in the subject, preview text and body.', 'Mainīgie darbojas tēmā, tekstā blakus tēmai un vēstules tekstā.')}</p>
                </div>
                <EmailPreview subject={renderVars(draft.subject, sampleVars)} html={previewHtml} />
            </section>
        </div>
    );
}
