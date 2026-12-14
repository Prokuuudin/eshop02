'use client';

import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Heading2, Heading3, Italic, Link2, List, ListOrdered, MoreHorizontal, Pilcrow, Underline, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MAIL_LIMITS, isMailLink, type MailTextNode } from '@/lib/mailings/document';
import { textNodesLength, textNodesToTiptap, tiptapToTextNodes } from './mail-editor-model';
import { firstImageFile } from './optimize-image';

/**
 * Formatted text of one block. Tiptap is only the editing surface: only the nodes and marks the
 * MailDocument knows are enabled (paragraph, heading 2/3, lists, bold, italic, underline, link),
 * and every change is converted to MailDocument text nodes. Pasted HTML is reduced to that schema;
 * Tiptap's HTML output is never used. An image pasted or dropped here goes to `onImageFile`
 * (a new image block), never into the text.
 */
export default function TextBlockEditor({ value, onChange, disabled, labelId, onImageFile }: {
    value: MailTextNode[];
    onChange: (value: MailTextNode[]) => void;
    disabled?: boolean;
    labelId: string;
    /** Takes a pasted or dropped image; false when it cannot (the image limit is reached). */
    onImageFile?: (file: File) => boolean;
}): React.ReactElement {
    const { l } = useAdminLocale();
    const [linkOpen, setLinkOpen] = useState(false);
    const [linkValue, setLinkValue] = useState('');
    const [linkInvalid, setLinkInvalid] = useState(false);
    const onChangeRef = useRef(onChange);
    const onImageRef = useRef(onImageFile);
    useEffect(() => { onChangeRef.current = onChange; onImageRef.current = onImageFile; }, [onChange, onImageFile]);
    const linkInput = useRef<HTMLInputElement>(null);
    useEffect(() => { if (linkOpen) linkInput.current?.focus(); }, [linkOpen]);

    const editor = useEditor({
        immediatelyRender: false,
        editable: !disabled,
        extensions: [
            StarterKit.configure({
                heading: { levels: [2, 3] },
                blockquote: false, code: false, codeBlock: false, horizontalRule: false, strike: false,
                link: {
                    openOnClick: false,
                    autolink: false,
                    linkOnPaste: false,
                    protocols: [],
                    isAllowedUri: (url) => isMailLink(url),
                },
            }),
        ],
        content: textNodesToTiptap(value) as JSONContent,
        editorProps: {
            attributes: {
                class: 'mail-editor__text min-h-24 rounded-b-md border border-t-0 border-input bg-background px-3 py-2 text-sm leading-relaxed focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-bold [&_h3]:mb-2 [&_h3]:text-lg [&_h3]:font-semibold [&_p]:mb-2 [&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:mb-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_a]:text-primary [&_a]:underline',
                'aria-labelledby': labelId,
                'aria-multiline': 'true',
                role: 'textbox',
            },
            handlePaste: (_view, event) => {
                const file = firstImageFile(event.clipboardData?.files);
                return !!file && !!onImageRef.current?.(file);
            },
            handleDrop: (_view, event, _slice, moved) => {
                const file = moved ? null : firstImageFile(event.dataTransfer?.files);
                return !!file && !!onImageRef.current?.(file);
            },
        },
        onUpdate: ({ editor: current }) => onChangeRef.current(tiptapToTextNodes(current.getJSON())),
    });

    useEffect(() => { editor?.setEditable(!disabled); }, [editor, disabled]);

    const active = useEditorState({
        editor,
        selector: ({ editor: current }) => current ? {
            bold: current.isActive('bold'),
            italic: current.isActive('italic'),
            underline: current.isActive('underline'),
            h2: current.isActive('heading', { level: 2 }),
            h3: current.isActive('heading', { level: 3 }),
            bullet: current.isActive('bulletList'),
            ordered: current.isActive('orderedList'),
            link: current.isActive('link'),
        } : null,
    });

    const length = textNodesLength(value);
    const over = length > MAIL_LIMITS.blockText;

    const openLink = () => {
        setLinkValue(typeof editor?.getAttributes('link').href === 'string' ? editor.getAttributes('link').href as string : '');
        setLinkInvalid(false);
        setLinkOpen(true);
    };
    const applyLink = () => {
        const href = linkValue.trim();
        if (!isMailLink(href)) {
            setLinkInvalid(true);
            return;
        }
        editor?.chain().focus().extendMarkRange('link').setLink({ href }).run();
        setLinkOpen(false);
    };

    const tool = (label: string, pressed: boolean | undefined, run: () => void, Icon: typeof Bold) => (
        <Button type="button" size="icon" variant={pressed ? 'secondary' : 'ghost'} className="h-8 w-8" aria-label={label} title={label}
            aria-pressed={!!pressed} disabled={disabled || !editor} onMouseDown={(event) => event.preventDefault()} onClick={run}>
            <Icon className="h-4 w-4" />
        </Button>
    );

    const more = (label: string, pressed: boolean | undefined, run: () => void, Icon: typeof Bold) => (
        <DropdownMenuItem onSelect={run} className={pressed ? 'font-medium' : undefined}>
            <Icon className="mr-2 h-4 w-4" aria-hidden />{label}{pressed ? ' ✓' : ''}
        </DropdownMenuItem>
    );

    return (
        <div className="mail-editor__text-block">
            <div role="toolbar" aria-label={l('Форматирование текста', 'Text formatting', 'Teksta formatēšana')}
                className="flex flex-wrap items-center gap-1 rounded-t-md border border-input bg-muted/40 px-1 py-1">
                {tool(l('Жирный', 'Bold', 'Treknraksts'), active?.bold, () => editor?.chain().focus().toggleBold().run(), Bold)}
                {tool(l('Курсив', 'Italic', 'Slīpraksts'), active?.italic, () => editor?.chain().focus().toggleItalic().run(), Italic)}
                {tool(l('Заголовок', 'Heading', 'Virsraksts'), active?.h2, () => editor?.chain().focus().toggleHeading({ level: 2 }).run(), Heading2)}
                {tool(l('Список', 'List', 'Saraksts'), active?.bullet, () => editor?.chain().focus().toggleBulletList().run(), List)}
                {tool(l('Ссылка', 'Link', 'Saite'), active?.link, openLink, Link2)}
                {/* Rarely used tools stay one click away. */}
                <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                        <Button type="button" size="icon" variant={active?.h3 || active?.underline || active?.ordered ? 'secondary' : 'ghost'} className="h-8 w-8"
                            aria-label={l('Ещё форматирование', 'More formatting', 'Vairāk formatēšanas')} title={l('Ещё', 'More', 'Vairāk')}
                            disabled={disabled || !editor} onMouseDown={(event) => event.preventDefault()}>
                            <MoreHorizontal className="h-4 w-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" onCloseAutoFocus={(event) => { event.preventDefault(); editor?.commands.focus(); }}>
                        {more(l('Подзаголовок', 'Subheading', 'Apakšvirsraksts'), active?.h3, () => editor?.chain().focus().toggleHeading({ level: 3 }).run(), Heading3)}
                        {more(l('Обычный текст', 'Normal text', 'Parasts teksts'), false, () => editor?.chain().focus().setParagraph().run(), Pilcrow)}
                        {more(l('Подчёркнутый', 'Underline', 'Pasvītrots'), active?.underline, () => editor?.chain().focus().toggleUnderline().run(), Underline)}
                        {more(l('Нумерованный список', 'Numbered list', 'Numurēts saraksts'), active?.ordered, () => editor?.chain().focus().toggleOrderedList().run(), ListOrdered)}
                        {active?.link && more(l('Убрать ссылку', 'Remove link', 'Noņemt saiti'), false, () => editor?.chain().focus().extendMarkRange('link').unsetLink().run(), Unlink)}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            {linkOpen && (
                <div className="flex flex-wrap items-start gap-2 border-x border-input bg-muted/20 px-2 py-2">
                    <div className="min-w-60 flex-1">
                        <Input ref={linkInput} value={linkValue} maxLength={MAIL_LIMITS.link} aria-invalid={linkInvalid}
                            aria-label={l('Адрес ссылки', 'Link address', 'Saites adrese')}
                            placeholder={l('https://… или /lv/catalog', 'https://… or /lv/catalog', 'https://… vai /lv/catalog')}
                            onChange={(event) => { setLinkValue(event.target.value); setLinkInvalid(false); }}
                            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyLink(); } }} />
                        {linkInvalid && (
                            <p className="mt-1 text-xs text-destructive">{l('Ссылка должна начинаться с https:// или быть адресом страницы магазина (/lv/…).', 'A link must start with https:// or be a shop page path (/lv/…).', 'Saitei jāsākas ar https:// vai jābūt veikala lapas ceļam (/lv/…).')}</p>
                        )}
                    </div>
                    <Button type="button" size="sm" onClick={applyLink}>{l('Применить', 'Apply', 'Lietot')}</Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => setLinkOpen(false)}>{l('Отмена', 'Cancel', 'Atcelt')}</Button>
                </div>
            )}
            <EditorContent editor={editor} />
            <p className={`mt-1 text-right text-[11px] ${over ? 'font-medium text-destructive' : 'text-muted-foreground'}`} aria-live="polite">
                {length} / {MAIL_LIMITS.blockText}
            </p>
        </div>
    );
}
