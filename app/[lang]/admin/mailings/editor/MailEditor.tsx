'use client';

import { useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { ArrowDown, ArrowUp, Copy, GripVertical, ImageIcon, Minus, MousePointerClick, Trash2, Type } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { BROADCAST_BANNER_ACCEPT } from '@/lib/broadcast-banner';
import { MAIL_LIMITS, isMailLink, type MailBlock, type MailDocument } from '@/lib/mailings/document';
import { blockAllowance, createBlockDrag, documentTextLength, duplicateBlock, insertBlock, moveBlock, removeBlock, type MailBlockType, type MailDocumentUpdate } from './mail-editor-model';
import type { MailImages } from './useMailImages';

// Tiptap runs only in the browser and only on this page.
const TextBlockEditor = dynamic(() => import('./TextBlockEditor'), {
    ssr: false,
    loading: () => <div className="h-32 animate-pulse rounded-md border border-input bg-muted/30" />,
});

type Translate = (ru: string, en: string, lv: string) => string;

function blockTitle(type: MailBlockType, l: Translate): string {
    if (type === 'text') return l('Текст', 'Text', 'Teksts');
    if (type === 'image') return l('Изображение или баннер', 'Image or banner', 'Attēls vai baneris');
    if (type === 'button') return l('Кнопка', 'Button', 'Poga');
    return l('Разделитель', 'Divider', 'Atdalītājs');
}

const LINK_HINT = (l: Translate) => l(
    'Ссылка должна начинаться с https:// или быть адресом страницы магазина (/lv/…).',
    'A link must start with https:// or be a shop page path (/lv/…).',
    'Saitei jāsākas ar https:// vai jābūt veikala lapas ceļam (/lv/…).'
);

function ImageBlockEditor({ block, onChange, images, disabled }: {
    block: Extract<MailBlock, { type: 'image' }>;
    onChange: (block: MailBlock) => void;
    images: MailImages;
    disabled?: boolean;
}): React.ReactElement {
    const { l, locale } = useAdminLocale();
    const input = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState<'size' | 'format' | 'upload' | null>(null);
    const [pickerOpen, setPickerOpen] = useState(false);
    const linkInvalid = !!block.link && !isMailLink(block.link);

    const upload = async (file: File) => {
        setError(null);
        setUploading(true);
        const result = await images.upload(file);
        setUploading(false);
        if ('error' in result) setError(result.error);
        else onChange({ ...block, asset: result.name });
    };
    const openPicker = () => {
        setPickerOpen(true);
        void images.loadLibrary();
    };

    return (
        <div className="mail-editor__image grid gap-3 sm:grid-cols-[10rem_1fr]">
            <div className="flex min-h-24 items-center justify-center rounded-md border border-dashed border-input bg-muted/20 p-1">
                {block.asset
                    // eslint-disable-next-line @next/next/no-img-element -- the original media, as in the email
                    ? <img src={images.src?.(block.asset) ?? `/api/media/${block.asset}`} alt={block.alt} className="max-h-32 w-full object-contain" />
                    : <span className="px-2 text-center text-xs text-muted-foreground">{l('Изображение не выбрано', 'No image chosen', 'Attēls nav izvēlēts')}</span>}
            </div>
            <div className="space-y-2">
                <input ref={input} type="file" accept={BROADCAST_BANNER_ACCEPT} hidden
                    onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = '';
                        if (file) void upload(file);
                    }} />
                <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={disabled || uploading} onClick={() => input.current?.click()}>
                        {uploading ? l('Загрузка…', 'Uploading…', 'Augšupielādē…') : l('Загрузить JPEG/PNG до 1 МБ', 'Upload JPEG/PNG up to 1 MB', 'Augšupielādēt JPEG/PNG līdz 1 MB')}
                    </Button>
                    <Button type="button" size="sm" variant="outline" disabled={disabled || uploading} onClick={openPicker}>
                        {l('Выбрать из загруженных', 'Choose an uploaded image', 'Izvēlēties augšupielādētu')}
                    </Button>
                </div>
                {error && (
                    <p role="alert" className="text-xs text-destructive">
                        {error === 'size' ? l('Размер файла превышает 1 МБ.', 'The file exceeds 1 MB.', 'Faila lielums pārsniedz 1 MB.')
                            : error === 'format' ? l('Выберите корректный файл JPEG или PNG.', 'Choose a valid JPEG or PNG file.', 'Izvēlieties derīgu JPEG vai PNG failu.')
                                : l('Загрузка не удалась. Попробуйте ещё раз.', 'Upload failed. Try again.', 'Augšupielāde neizdevās. Mēģiniet vēlreiz.')}
                    </p>
                )}
                <label className="block space-y-1 text-sm">
                    <span>{l('Описание изображения (обязательно)', 'Image description (required)', 'Attēla apraksts (obligāts)')}</span>
                    <Input value={block.alt} maxLength={MAIL_LIMITS.alt} disabled={disabled} aria-invalid={!!block.asset && !block.alt.trim()}
                        onChange={(event) => onChange({ ...block, alt: event.target.value })}
                        placeholder={l('Что изображено — увидят, если картинки отключены', 'What it shows — seen when images are off', 'Kas attēlots — redzams, ja attēli ir izslēgti')} />
                </label>
                <label className="block space-y-1 text-sm">
                    <span>{l('Ссылка при нажатии (необязательно)', 'Link on click (optional)', 'Saite, uzklikšķinot (pēc izvēles)')}</span>
                    <Input value={block.link ?? ''} maxLength={MAIL_LIMITS.link} disabled={disabled} aria-invalid={linkInvalid}
                        placeholder="https://…"
                        onChange={(event) => {
                            const link = event.target.value.trim();
                            const { link: _old, ...rest } = block;
                            onChange(link ? { ...rest, link } : rest);
                        }} />
                    {linkInvalid && <span className="block text-xs text-destructive">{LINK_HINT(l)}</span>}
                </label>
            </div>
            <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{l('Загруженные изображения', 'Uploaded images', 'Augšupielādētie attēli')}</DialogTitle>
                        <DialogDescription>{l('Выберите изображение для этого блока.', 'Choose an image for this block.', 'Izvēlieties attēlu šim blokam.')}</DialogDescription>
                    </DialogHeader>
                    <div className="max-h-[60vh] overflow-y-auto" aria-busy={images.library?.status === 'loading'}>
                        {images.library?.status === 'loading' && <p role="status" className="text-sm">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>}
                        {images.library?.status === 'error' && <p role="alert" className="text-sm text-destructive">{l('Не удалось загрузить список изображений.', 'Could not load the image list.', 'Neizdevās ielādēt attēlu sarakstu.')}</p>}
                        {images.library?.status === 'ready' && (images.library.files.length ? (
                            <div className="grid grid-cols-2 gap-2 p-1 sm:grid-cols-3">
                                {images.library.files.map(({ name, createdAt }) => {
                                    const date = new Date(createdAt).toLocaleString(locale);
                                    return (
                                        <Button key={name} type="button" variant={block.asset === name ? 'secondary' : 'outline'} className="h-auto min-w-0 flex-col whitespace-normal p-2 text-xs"
                                            aria-label={`${l('Выбрать изображение', 'Select image', 'Izvēlēties attēlu')} · ${date}`}
                                            onClick={() => { onChange({ ...block, asset: name }); setPickerOpen(false); }}>
                                            {/* eslint-disable-next-line @next/next/no-img-element -- the original media, as in the email */}
                                            <img src={images.src?.(name) ?? `/api/media/${name}`} alt="" loading="lazy" className="h-20 w-full object-contain" />
                                            <span>{date}</span>
                                        </Button>
                                    );
                                })}
                            </div>
                        ) : (
                            <p className="text-sm text-muted-foreground">{l('Загруженных изображений пока нет.', 'No images have been uploaded yet.', 'Vēl nav augšupielādētu attēlu.')}</p>
                        ))}
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}

function ButtonBlockEditor({ block, onChange, disabled }: {
    block: Extract<MailBlock, { type: 'button' }>;
    onChange: (block: MailBlock) => void;
    disabled?: boolean;
}): React.ReactElement {
    const { l } = useAdminLocale();
    const linkInvalid = !!block.link && !isMailLink(block.link);
    return (
        <div className="mail-editor__button grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm">
                <span>{l('Текст кнопки', 'Button text', 'Pogas teksts')}</span>
                <Input value={block.label} maxLength={MAIL_LIMITS.buttonLabel} disabled={disabled} onChange={(event) => onChange({ ...block, label: event.target.value })}
                    placeholder={l('Например: Перейти в каталог', 'For example: Go to the catalogue', 'Piemēram: Uz katalogu')} />
            </label>
            <label className="block space-y-1 text-sm">
                <span>{l('Ссылка', 'Link', 'Saite')}</span>
                <Input value={block.link} maxLength={MAIL_LIMITS.link} disabled={disabled} aria-invalid={linkInvalid}
                    placeholder={l('https://… или /lv/catalog', 'https://… or /lv/catalog', 'https://… vai /lv/catalog')}
                    onChange={(event) => onChange({ ...block, link: event.target.value.trim() })} />
                {linkInvalid && <span className="block text-xs text-destructive">{LINK_HINT(l)}</span>}
            </label>
            <fieldset className="sm:col-span-2">
                <legend className="mb-1 text-sm">{l('Выравнивание', 'Alignment', 'Līdzinājums')}</legend>
                <RadioGroup value={block.align} disabled={disabled} onValueChange={(value) => onChange({ ...block, align: value === 'left' ? 'left' : 'center' })} className="flex gap-4">
                    {(['left', 'center'] as const).map((align) => (
                        <label key={align} htmlFor={`${block.id}-align-${align}`} className="flex cursor-pointer items-center gap-2 text-sm">
                            <RadioGroupItem id={`${block.id}-align-${align}`} value={align} />
                            {align === 'left' ? l('Слева', 'Left', 'Pa kreisi') : l('По центру', 'Centre', 'Centrā')}
                        </label>
                    ))}
                </RadioGroup>
            </fieldset>
        </div>
    );
}

/**
 * Block editor of a MailDocument: add, edit, duplicate, delete and reorder (arrows or dragging
 * by the handle) text, image, button and divider blocks. Limits are the server's; the add
 * buttons stop at them and the counters show them.
 */
export function MailEditor({ doc, onChange, images, disabled, errorBlock }: {
    doc: MailDocument;
    onChange: (update: MailDocumentUpdate) => void;
    images: MailImages;
    disabled?: boolean;
    /** Index of a block the last validation or server error points to. */
    errorBlock?: number | null;
}): React.ReactElement {
    const { l } = useAdminLocale();
    // The handlers read the drag synchronously; the state only styles the dragged block.
    const [drag] = useState(createBlockDrag);
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const [dropIndex, setDropIndex] = useState<number | null>(null);
    const setBlocks = (change: (blocks: MailBlock[]) => MailBlock[]) => onChange((current) => ({ ...current, blocks: change(current.blocks) }));
    // By id, not position: a text editor may report a change after blocks were reordered.
    const updateBlock = (block: MailBlock) => setBlocks((blocks) => blocks.map((b) => (b.id === block.id ? block : b)));
    const allowance = blockAllowance(doc.blocks);
    const total = documentTextLength(doc);
    const images_ = doc.blocks.filter((b) => b.type === 'image').length;
    const buttons = doc.blocks.filter((b) => b.type === 'button').length;
    const ADD: { type: MailBlockType; Icon: typeof Type }[] = [
        { type: 'text', Icon: Type }, { type: 'image', Icon: ImageIcon }, { type: 'button', Icon: MousePointerClick }, { type: 'divider', Icon: Minus },
    ];

    return (
        <div className="mail-editor space-y-3">
            <ol className="space-y-3" aria-label={l('Блоки письма', 'Letter blocks', 'Vēstules bloki')}>
                {doc.blocks.map((block, index) => {
                    const titleId = `mail-block-${block.id}-title`;
                    const highlighted = errorBlock === index;
                    return (
                        <li key={block.id}
                            onDragOver={(event) => { if (drag.over()) { event.preventDefault(); setDropIndex(index); } }}
                            onDragLeave={() => setDropIndex((current) => (current === index ? null : current))}
                            onDrop={(event) => {
                                const move = drag.drop(index);
                                if (!move) return;
                                event.preventDefault();
                                setBlocks((blocks) => moveBlock(blocks, move.from, move.to));
                                setDragIndex(null);
                                setDropIndex(null);
                            }}
                            className={`mail-editor__block rounded-lg border bg-card p-3 transition-colors ${highlighted ? 'border-destructive' : 'border-border'} ${dropIndex === index && dragIndex !== index ? 'ring-2 ring-primary' : ''} ${dragIndex === index ? 'opacity-60' : ''}`}>
                            <div className="mb-2 flex items-center gap-1">
                                <span draggable={!disabled} role="button" tabIndex={-1}
                                    aria-label={l('Перетащите, чтобы изменить порядок', 'Drag to reorder', 'Velciet, lai mainītu secību')}
                                    title={l('Перетащите, чтобы изменить порядок', 'Drag to reorder', 'Velciet, lai mainītu secību')}
                                    onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', block.id); drag.start(index); setDragIndex(index); }}
                                    onDragEnd={() => { drag.end(); setDragIndex(null); setDropIndex(null); }}
                                    className="cursor-grab rounded p-1 text-muted-foreground hover:bg-muted active:cursor-grabbing">
                                    <GripVertical className="h-4 w-4" />
                                </span>
                                <span id={titleId} className="text-sm font-medium">{index + 1}. {blockTitle(block.type, l)}</span>
                                <div className="ml-auto flex items-center gap-1">
                                    <Button type="button" size="icon" variant="ghost" className="h-8 w-8" disabled={disabled || index === 0}
                                        aria-label={l('Переместить выше', 'Move up', 'Pārvietot augstāk')} title={l('Переместить выше', 'Move up', 'Pārvietot augstāk')}
                                        onClick={() => setBlocks((blocks) => moveBlock(blocks, index, index - 1))}><ArrowUp className="h-4 w-4" /></Button>
                                    <Button type="button" size="icon" variant="ghost" className="h-8 w-8" disabled={disabled || index === doc.blocks.length - 1}
                                        aria-label={l('Переместить ниже', 'Move down', 'Pārvietot zemāk')} title={l('Переместить ниже', 'Move down', 'Pārvietot zemāk')}
                                        onClick={() => setBlocks((blocks) => moveBlock(blocks, index, index + 1))}><ArrowDown className="h-4 w-4" /></Button>
                                    <Button type="button" size="icon" variant="ghost" className="h-8 w-8" disabled={disabled || !allowance[block.type]}
                                        aria-label={l('Дублировать', 'Duplicate', 'Dublēt')} title={l('Дублировать', 'Duplicate', 'Dublēt')}
                                        onClick={() => setBlocks((blocks) => duplicateBlock(blocks, index))}><Copy className="h-4 w-4" /></Button>
                                    <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-destructive hover:text-destructive" disabled={disabled || doc.blocks.length === 1}
                                        aria-label={l('Удалить блок', 'Delete block', 'Dzēst bloku')} title={l('Удалить блок', 'Delete block', 'Dzēst bloku')}
                                        onClick={() => setBlocks((blocks) => removeBlock(blocks, index))}><Trash2 className="h-4 w-4" /></Button>
                                </div>
                            </div>
                            {block.type === 'text' && (
                                <TextBlockEditor value={block.content} disabled={disabled} labelId={titleId}
                                    onChange={(content) => setBlocks((blocks) => blocks.map((b) => (b.id === block.id && b.type === 'text' ? { ...b, content } : b)))} />
                            )}
                            {block.type === 'image' && <ImageBlockEditor block={block} images={images} disabled={disabled} onChange={updateBlock} />}
                            {block.type === 'button' && <ButtonBlockEditor block={block} disabled={disabled} onChange={updateBlock} />}
                            {block.type === 'divider' && <hr className="my-2 border-border" aria-hidden />}
                        </li>
                    );
                })}
            </ol>

            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border p-3">
                <span className="text-sm font-medium">{l('Добавить блок:', 'Add a block:', 'Pievienot bloku:')}</span>
                {ADD.map(({ type, Icon }) => (
                    <Button key={type} type="button" size="sm" variant="outline" disabled={disabled || !allowance[type]} onClick={() => setBlocks((blocks) => insertBlock(blocks, type))}>
                        <Icon className="mr-1 h-4 w-4" />{blockTitle(type, l)}
                    </Button>
                ))}
            </div>
            <p className="text-xs text-muted-foreground" aria-live="polite">
                {l('Блоков', 'Blocks', 'Bloki')}: {doc.blocks.length}/{MAIL_LIMITS.blocks} · {l('изображений', 'images', 'attēli')}: {images_}/{MAIL_LIMITS.images} · {l('кнопок', 'buttons', 'pogas')}: {buttons}/{MAIL_LIMITS.buttons} · {l('символов текста', 'text characters', 'teksta rakstzīmes')}: <span className={total > MAIL_LIMITS.documentText ? 'font-medium text-destructive' : ''}>{total}/{MAIL_LIMITS.documentText}</span>
            </p>
        </div>
    );
}
