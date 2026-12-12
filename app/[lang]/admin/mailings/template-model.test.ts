import { describe, expect, it } from 'vitest';
import { parseMailTemplateContent } from '@/lib/mailings/saved-mail';
import { NOTIFICATION_ACCENT } from '@/lib/mailings/render-email';
import { emptyAccountCard } from './account-send-model';
import { emptyMailDocument } from './editor/mail-editor-model';
import {
    emptyTemplateContent, templateContent, templateErrorMessage, templateKindLabel, templateMeaningful, templatePreviewOptions,
} from './template-model';

const l = (ru: string) => ru;

describe('template content of the editor', () => {
    it('is valid template content of its kind and holds no recipients, channel or attachments', () => {
        for (const kind of ['marketing', 'service'] as const) {
            const content = emptyTemplateContent(kind);
            expect(Object.keys(content).sort()).toEqual(['card', 'document', 'subject', 'type', 'version']);
            expect(parseMailTemplateContent(kind, content).ok).toBe(true);
        }
        expect(emptyTemplateContent('marketing').type).toBe('promo');
        expect(emptyTemplateContent('service').type).toBe('info');
        const content = templateContent({ subject: 'S', doc: emptyMailDocument(), type: 'warning', card: { ...emptyAccountCard(), title: 'T' } });
        expect(parseMailTemplateContent('service', content).ok).toBe(true);
        expect(parseMailTemplateContent('marketing', content).ok).toBe(false);
    });

    it('an empty new template is not worth saving; a name, subject, text or card is', () => {
        expect(templateMeaningful(emptyTemplateContent('marketing'))).toBe(false);
        expect(templateMeaningful(emptyTemplateContent('marketing'), ' Name ')).toBe(true);
        expect(templateMeaningful({ ...emptyTemplateContent('service'), subject: 'S' })).toBe(true);
        expect(templateMeaningful({ ...emptyTemplateContent('service'), card: { ...emptyAccountCard(), message: 'M' } })).toBe(true);
    });

    it('previews like the send: marketing with the unsubscribe footer, service in its type colour without it', () => {
        expect(templatePreviewOptions('marketing', 'promo')).toEqual({ unsubscribe: true });
        expect(templatePreviewOptions('service', 'warning')).toEqual({ accent: NOTIFICATION_ACCENT.warning, unsubscribe: false });
    });

    it('labels and messages', () => {
        expect(templateKindLabel('marketing', 'promo', l)).toBe('Рекламный');
        expect(templateKindLabel('service', 'warning', l)).toBe('Служебный · важно');
        expect(templateErrorMessage({ error: 'template_conflict' }, l)).toMatch(/Шаблон уже изменён/u);
        expect(templateErrorMessage({ error: 'forbidden' }, l)).toMatch(/служебные шаблоны/u);
        expect(templateErrorMessage({ error: 'invalid_content' }, l)).toMatch(/Шаблон не сохранён/u);
        expect(templateErrorMessage({ error: 'subject_required' }, l)).toBe('Введите тему письма.');
    });
});
