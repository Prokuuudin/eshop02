import { describe, expect, it } from 'vitest';
import { MAIL_LIMITS, parseMailDocument, type MailBlock, type MailDocument, type MailTextNode } from '@/lib/mailings/document';
import { UNSUBSCRIBE_LABELS, renderMailDocument } from '@/lib/mailings/render-document';
import {
    blockAllowance, createBlockDrag, draftHasContent, duplicateBlock, emptyMailDocument, errorBlockIndex, followSubjectAlt, insertBlock, letterProblems, mailErrorMessage, moveBlock, newBlock,
    previewMailHtml, removeBlock, subjectAlt, textNodesToTiptap, tiptapToTextNodes, problemBlocks, type TiptapNode,
} from './mail-editor-model';

const ASSET = 'broadcast-banner-00000000-0000-4000-8000-000000000001.png';
const text = (value: string, marks: TiptapNode['marks'] = undefined): TiptapNode => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const para = (...content: TiptapNode[]): TiptapNode => ({ type: 'paragraph', content });
const textBlock = (id: string, content: MailTextNode[]): MailBlock => ({ id, type: 'text', content });
const hello: MailTextNode[] = [{ type: 'paragraph', children: [{ text: 'Sveiki, {first_name}!' }] }];
const ru = (r: string) => r;
const en = (_r: string, e: string) => e;
const lv = (_r: string, _e: string, v: string) => v;

describe('Tiptap JSON ↔ MailDocument text nodes', () => {
    it('keeps paragraphs, headings, lists, marks, links and line breaks', () => {
        const editorJson: TiptapNode = {
            type: 'doc',
            content: [
                { type: 'heading', attrs: { level: 2 }, content: [text('Jaunumi')] },
                { type: 'heading', attrs: { level: 3 }, content: [text('Decembris')] },
                para(
                    text('Parasts '), text('trekns', [{ type: 'bold' }]), text(' '), text('slīps', [{ type: 'italic' }]), text(' '),
                    text('pasvītrots', [{ type: 'underline' }]), { type: 'hardBreak' },
                    text('katalogs', [{ type: 'bold' }, { type: 'link', attrs: { href: '/lv/catalog' } }]),
                    text(' un '), text('ārēja', [{ type: 'link', attrs: { href: 'https://example.com/a?b=1' } }]),
                ),
                { type: 'bulletList', content: [{ type: 'listItem', content: [para(text('Viens'))] }, { type: 'listItem', content: [para(text('Divi', [{ type: 'bold' }]))] }] },
                { type: 'orderedList', content: [{ type: 'listItem', content: [para(text('Pirmais'))] }] },
            ],
        };
        const nodes = tiptapToTextNodes(editorJson);
        expect(nodes).toEqual([
            { type: 'heading', level: 2, children: [{ text: 'Jaunumi' }] },
            { type: 'heading', level: 3, children: [{ text: 'Decembris' }] },
            {
                type: 'paragraph',
                children: [
                    { text: 'Parasts ' }, { text: 'trekns', bold: true }, { text: ' ' }, { text: 'slīps', italic: true }, { text: ' ' },
                    { text: 'pasvītrots', underline: true }, { text: '\n' },
                    { text: 'katalogs', bold: true, link: '/lv/catalog' }, { text: ' un ' }, { text: 'ārēja', link: 'https://example.com/a?b=1' },
                ],
            },
            { type: 'list', ordered: false, items: [[{ text: 'Viens' }], [{ text: 'Divi', bold: true }]] },
            { type: 'list', ordered: true, items: [[{ text: 'Pirmais' }]] },
        ]);
        // Back to the editor and again to nodes: nothing changes.
        expect(tiptapToTextNodes(textNodesToTiptap(nodes))).toEqual(nodes);
        // The result is a valid MailDocument.
        expect(parseMailDocument({ version: 1, blocks: [textBlock('t1', nodes)] }).ok).toBe(true);
    });

    it('drops links the server would refuse and keeps their text', () => {
        const nodes = tiptapToTextNodes({
            type: 'doc',
            content: [para(
                text('js', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
                text('http', [{ type: 'link', attrs: { href: 'http://example.com' } }]),
                text('proto', [{ type: 'link', attrs: { href: '//evil.example' } }]),
                text('data', [{ type: 'link', attrs: { href: 'data:text/html,x' } }]),
            )],
        });
        expect(nodes).toEqual([{ type: 'paragraph', children: [{ text: 'jshttpprotodata' }] }]);
    });

    it('ignores nodes and marks outside the schema (pasted content)', () => {
        const nodes = tiptapToTextNodes({
            type: 'doc',
            content: [
                { type: 'blockquote', content: [para(text('quote'))] },
                { type: 'codeBlock', content: [text('code')] },
                para(text('a', [{ type: 'strike' }, { type: 'code' }, { type: 'textStyle', attrs: { color: 'red' } }])),
                { type: 'image', attrs: { src: 'https://example.com/x.png' } },
            ],
        });
        expect(nodes).toEqual([{ type: 'paragraph', children: [{ text: 'a' }] }]);
    });

    it('flattens nested lists and joins item paragraphs with a line break', () => {
        const nodes = tiptapToTextNodes({
            type: 'doc',
            content: [{
                type: 'bulletList',
                content: [{
                    type: 'listItem',
                    content: [para(text('Augšā')), para(text('turpinājums')), { type: 'orderedList', content: [{ type: 'listItem', content: [para(text('Iekšā'))] }] }],
                }],
            }],
        });
        expect(nodes).toEqual([{ type: 'list', ordered: false, items: [[{ text: 'Augšā\nturpinājums' }], [{ text: 'Iekšā' }]] }]);
    });

    it('an empty editor is one empty paragraph', () => {
        expect(tiptapToTextNodes({ type: 'doc', content: [] })).toEqual([{ type: 'paragraph', children: [] }]);
        expect(tiptapToTextNodes({ type: 'doc', content: [para()] })).toEqual([{ type: 'paragraph', children: [] }]);
    });

    it('line breaks become hard breaks in the editor', () => {
        expect(textNodesToTiptap([{ type: 'paragraph', children: [{ text: 'a\nb', bold: true }] }])).toEqual({
            type: 'doc',
            content: [para(text('a', [{ type: 'bold' }]), { type: 'hardBreak' }, text('b', [{ type: 'bold' }]))],
        });
    });
});

describe('block operations', () => {
    const blocks: MailBlock[] = [textBlock('a', hello), { id: 'b', type: 'divider' }, { id: 'c', type: 'button', label: 'Uz katalogu', link: '/lv/catalog', align: 'center' }];

    it('moves, duplicates with a new id, removes and inserts', () => {
        expect(moveBlock(blocks, 0, 2).map((b) => b.id)).toEqual(['b', 'c', 'a']);
        expect(moveBlock(blocks, 2, 0).map((b) => b.id)).toEqual(['c', 'a', 'b']);
        expect(moveBlock(blocks, 0, 5)).toBe(blocks);
        const duplicated = duplicateBlock(blocks, 0, 'a2');
        expect(duplicated.map((b) => b.id)).toEqual(['a', 'a2', 'b', 'c']);
        expect(duplicated[1]).toEqual({ ...blocks[0], id: 'a2' });
        expect((duplicated[1] as Extract<MailBlock, { type: 'text' }>).content).not.toBe((blocks[0] as Extract<MailBlock, { type: 'text' }>).content);
        expect(removeBlock(blocks, 1).map((b) => b.id)).toEqual(['a', 'c']);
        expect(insertBlock(blocks, 'image', 1, 'i')).toEqual([blocks[0], { id: 'i', type: 'image', asset: '', alt: '' }, blocks[1], blocks[2]]);
        expect(insertBlock(blocks, 'image', 3, 'j', 'Ziemas akcija')[3]).toEqual({ id: 'j', type: 'image', asset: '', alt: 'Ziemas akcija' });
    });

    it('drag: the first dragover after dragstart allows the drop; moves down and up', () => {
        const drag = createBlockDrag();
        expect(drag.over()).toBe(false);
        drag.start(0);
        expect(drag.over()).toBe(true); // synchronously, before any re-render
        const down = drag.drop(2);
        expect(down).toEqual({ from: 0, to: 2 });
        expect(moveBlock(blocks, down!.from, down!.to).map((b) => b.id)).toEqual(['b', 'c', 'a']);
        expect(drag.over()).toBe(false);
        drag.end();
        drag.start(2);
        const up = drag.drop(0);
        expect(moveBlock(blocks, up!.from, up!.to).map((b) => b.id)).toEqual(['c', 'a', 'b']);
    });

    it('drag: a cancelled drag resets, and a drop without a drag does nothing', () => {
        const drag = createBlockDrag();
        expect(drag.drop(1)).toBeNull();
        drag.start(1);
        drag.end(); // Escape or released outside the list
        expect(drag.over()).toBe(false);
        expect(drag.drop(0)).toBeNull();
        drag.start(1);
        const same = drag.drop(1);
        expect(moveBlock(blocks, same!.from, same!.to)).toBe(blocks);
    });

    it('new block ids pass the schema', () => {
        const doc: MailDocument = { version: 1, blocks: [textBlock(newBlock('text').id, hello), newBlock('divider')] };
        expect(parseMailDocument(doc).ok).toBe(true);
    });

    it('stops adding at the server limits', () => {
        const images = Array.from({ length: MAIL_LIMITS.images }, (_, i): MailBlock => ({ id: `i${i}`, type: 'image', asset: ASSET, alt: 'x' }));
        expect(blockAllowance(images)).toEqual({ text: true, divider: true, image: false, button: true });
        const full = Array.from({ length: MAIL_LIMITS.blocks }, (_, i): MailBlock => ({ id: `d${i}`, type: 'divider' }));
        expect(blockAllowance(full)).toEqual({ text: false, divider: false, image: false, button: false });
    });
});

describe('letterProblems and messages', () => {
    const doc = (blocks: MailBlock[]): MailDocument => ({ version: 1, blocks });

    it('asks for a subject and some text', () => {
        expect(letterProblems(' ', doc([textBlock('a', hello)]))).toEqual([{ error: 'subject_required' }]);
        expect(letterProblems('x'.repeat(MAIL_LIMITS.subject + 1), doc([textBlock('a', hello)]))).toEqual([{ error: 'subject_too_long', max: MAIL_LIMITS.subject }]);
        expect(letterProblems('Tēma', emptyMailDocument())).toEqual([{ error: 'body_required' }]);
        // Spaces alone are no text, as for the server.
        expect(letterProblems('Tēma', doc([textBlock('a', [{ type: 'paragraph', children: [{ text: '  ' }] }])]))).toEqual([{ error: 'body_required' }]);
        expect(letterProblems('Tēma', doc([textBlock('a', hello)]))).toEqual([]);
    });

    it('reports unfinished blocks with their position, as the server does', () => {
        // An image without a description is a decorative image: it does not block the send.
        expect(letterProblems('Tēma', doc([textBlock('a', hello), { id: 'i', type: 'image', asset: ASSET, alt: '' }]))).toEqual([]);

        const [unfinished] = letterProblems('Tēma', doc([textBlock('a', hello), { id: 'c', type: 'button', label: ' ', link: '/lv/catalog', align: 'left' }]));
        expect(unfinished).toMatchObject({ error: 'invalid_document', path: 'blocks.1.label', reason: 'required' });
        expect(errorBlockIndex(unfinished?.path)).toBe(1);
        expect(mailErrorMessage(unfinished!, ru)).toBe('Введите текст кнопки (блок 2).');
        expect(mailErrorMessage(unfinished!, en)).toBe('Enter the button text (block 2).');
        expect(mailErrorMessage(unfinished!, lv)).toBe('Ievadiet pogas tekstu (2. bloks).');

        const [badLink] = letterProblems('Tēma', doc([textBlock('a', hello), { id: 'c', type: 'button', label: 'Uz', link: 'javascript:alert(1)', align: 'left' }]));
        expect(badLink).toMatchObject({ path: 'blocks.1.link', reason: 'invalid_link' });
        expect(mailErrorMessage(badLink!, en)).toContain('https://');

        const [noImage] = letterProblems('Tēma', doc([textBlock('a', hello), { id: 'i', type: 'image', asset: '', alt: 'x' }]));
        expect(mailErrorMessage(noImage!, ru)).toBe('Выберите изображение (блок 2).');
    });

    it('collects every problem at once, names each block and marks it once', () => {
        const letter = doc([
            textBlock('a', [{ type: 'paragraph', children: [] }]),
            { id: 'i', type: 'image', asset: '', alt: '' },
            { id: 'b', type: 'button', label: '', link: '', align: 'center' },
            { id: 'j', type: 'image', asset: '', alt: '' },
        ]);
        const problems = letterProblems('', letter);
        expect(problems.map((problem) => problem.path ?? problem.error)).toEqual([
            'subject_required', 'blocks.1.asset', 'blocks.2.label', 'blocks.2.link', 'blocks.3.asset', 'body_required',
        ]);
        expect(problemBlocks(problems)).toEqual([1, 2, 3]);
        expect(problems.slice(1, 3).map((problem) => mailErrorMessage(problem, ru))).toEqual(['Выберите изображение (блок 2).', 'Введите текст кнопки (блок 3).']);
        // Fixing one block leaves the others reported.
        const fixed = doc([textBlock('a', hello), { id: 'i', type: 'image', asset: ASSET, alt: '' }, ...letter.blocks.slice(2)]);
        expect(problemBlocks(letterProblems('Tēma', fixed))).toEqual([2, 3]);
    });

    it('image descriptions follow the subject until edited by hand', () => {
        expect(subjectAlt('  Ziemas akcija ')).toBe('Ziemas akcija');
        expect(subjectAlt('')).toBe('');
        expect(subjectAlt('x'.repeat(MAIL_LIMITS.alt + 10))).toHaveLength(MAIL_LIMITS.alt);

        const image = (id: string, alt: string): MailBlock => ({ id, type: 'image', asset: ASSET, alt });
        const letter = doc([textBlock('a', hello), image('auto', 'Ziema'), image('own', 'Matu krāsas'), image('empty', ''), image('typed', 'Ziema')]);
        const next = followSubjectAlt(letter, 'Ziema', 'Ziemas akcija', new Set(['typed']));
        expect(next.blocks.map((b) => (b.type === 'image' ? b.alt : null))).toEqual([null, 'Ziemas akcija', 'Matu krāsas', '', 'Ziema']);
        expect(next.blocks[0]).toBe(letter.blocks[0]);

        // Without a subject the description stays empty, and an empty one follows the first subject.
        const blank = doc([textBlock('a', hello), image('i', '')]);
        expect(followSubjectAlt(blank, '', 'Akcija').blocks[1]).toMatchObject({ alt: 'Akcija' });
        expect(followSubjectAlt(doc([textBlock('a', hello), image('i', 'Akcija')]), 'Akcija', ' ').blocks[1]).toMatchObject({ alt: '' });
        // Nothing to change: the same document is returned (no re-render, no unsaved change).
        expect(followSubjectAlt(letter, 'Ziema', 'Ziema ')).toBe(letter);
        expect(followSubjectAlt(blank, 'Cits', 'Vēl cits')).toBe(blank);
    });

    it('explains the server limits', () => {
        const [long] = letterProblems('Tēma', doc([textBlock('a', [{ type: 'paragraph', children: [{ text: 'x'.repeat(3000) }, { text: 'y'.repeat(3000), bold: true }] }])]));
        expect(long).toMatchObject({ error: 'invalid_document', reason: 'too_long', path: 'blocks.0' });
        expect(mailErrorMessage(long!, ru)).toBe('Превышен допустимый размер (блок 1): сократите текст.');
        expect(mailErrorMessage({ error: 'rendered_too_large' }, lv)).toContain('90 KB');
        expect(mailErrorMessage({ error: 'document_too_large' }, en)).toContain('64 KB');
        expect(mailErrorMessage({ error: 'too_many_recipients', max: 500 }, ru)).toContain('500');
        expect(mailErrorMessage({ error: 'invalid_document', path: 'blocks', reason: 'too_many_images' }, en)).toBe(`At most ${MAIL_LIMITS.images} images per letter.`);
    });

    it('warns against a blind retry when the send was not confirmed', () => {
        for (const error of ['network', 'internal_error']) {
            expect(mailErrorMessage({ error }, ru)).toContain('не отправляйте повторно');
            expect(mailErrorMessage({ error }, en)).toContain('do not send again');
            expect(mailErrorMessage({ error }, lv)).toContain('nesūtiet atkārtoti');
        }
    });
});

describe('draftHasContent', () => {
    it('an untouched form is not a draft to protect', () => {
        expect(draftHasContent('', emptyMailDocument())).toBe(false);
        expect(draftHasContent('  ', { ...emptyMailDocument(), preheader: ' ' })).toBe(false);
    });
    it('a subject, preheader, text or added block is', () => {
        expect(draftHasContent('Tēma', emptyMailDocument())).toBe(true);
        expect(draftHasContent('', { ...emptyMailDocument(), preheader: 'x' })).toBe(true);
        expect(draftHasContent('', { version: 1, blocks: [textBlock('a', hello)] })).toBe(true);
        expect(draftHasContent('', { version: 1, blocks: [{ id: 'd', type: 'divider' }] })).toBe(true);
        expect(draftHasContent('', { version: 1, blocks: [textBlock('a', [{ type: 'paragraph', children: [] }]), textBlock('b', [{ type: 'paragraph', children: [] }])] })).toBe(true);
    });
});

describe('previewMailHtml', () => {
    const vars = { first_name: 'Jānis', last_name: 'Bērziņš', email: 'customer@example.com' };
    const site = 'https://shop.example';

    it('is the send renderer output for a valid letter', () => {
        const doc: MailDocument = {
            version: 1,
            preheader: 'Īsi',
            blocks: [
                textBlock('a', [{ type: 'heading', level: 2, children: [{ text: 'Sveiki, {first_name}!' }] }]),
                { id: 'i', type: 'image', asset: ASSET, alt: 'Baneris', link: '/lv/catalog' },
                { id: 'c', type: 'button', label: 'Uz katalogu', link: 'https://example.com/x', align: 'center' },
                { id: 'd', type: 'divider' },
            ],
        };
        const html = previewMailHtml(doc, vars, site);
        const personal: MailDocument = { ...doc, blocks: [textBlock('a', [{ type: 'heading', level: 2, children: [{ text: 'Sveiki, Jānis!' }] }]), ...doc.blocks.slice(1)] };
        expect(html).toBe(renderMailDocument(personal, { siteUrl: site, assetSrc: (asset) => `/api/media/${asset}`, unsubUrl: '#' }).html);
        expect(html).toContain('Sveiki, Jānis!');
        expect(html).toContain(`/api/media/${ASSET}`);
        expect(html).toContain('https://shop.example/lv/catalog');
    });

    it('leaves out what the send would refuse instead of rendering it', () => {
        const html = previewMailHtml({
            version: 1,
            blocks: [
                textBlock('a', [{ type: 'paragraph', children: [{ text: 'x', link: 'javascript:alert(1)' }] }]),
                { id: 'i', type: 'image', asset: '', alt: '' },
                { id: 'j', type: 'image', asset: ASSET, alt: 'a', link: 'javascript:alert(2)' },
                { id: 'c', type: 'button', label: 'Poga', link: 'javascript:alert(3)', align: 'left' },
            ],
        }, vars, site);
        expect(html).not.toBeNull();
        expect(html).not.toMatch(/javascript:/iu);
        expect(html).toContain('href="#"');
    });

    it('is null while there is nothing to show', () => {
        expect(previewMailHtml(emptyMailDocument(), vars, site)).toBeNull();
    });

    it('renders a notification as the send does: type colour, footer only for marketing', () => {
        const doc: MailDocument = { version: 1, blocks: [textBlock('a', [{ type: 'paragraph', children: [{ text: 'Pasūtījums' }] }])] };
        const service = previewMailHtml(doc, vars, site, { accent: '#d97706', unsubscribe: false });
        expect(service).toBe(renderMailDocument(doc, { siteUrl: site, assetSrc: (asset) => `/api/media/${asset}`, unsubUrl: null, accent: '#d97706' }).html);
        expect(service).not.toContain(UNSUBSCRIBE_LABELS[1]);
        const promo = previewMailHtml(doc, vars, site, { accent: '#7c3aed', unsubscribe: true });
        expect(promo).toContain('#7c3aed');
        expect(promo).toContain(UNSUBSCRIBE_LABELS[1]);
    });
});
