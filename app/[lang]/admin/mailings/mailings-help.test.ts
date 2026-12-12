import { describe, expect, it } from 'vitest';
import { mailingsHelp } from './mailings-help';

describe('mailings help', () => {
    it('has every part in every language', () => {
        const ru = mailingsHelp('ru');
        expect(ru.map((s) => s.id)).toEqual(['create', 'drafts', 'autosave', 'conflict', 'templates', 'statuses', 'no-retry', 'test-letter']);
        for (const language of ['ru', 'en', 'lv'] as const) {
            const sections = mailingsHelp(language);
            expect(sections.map((s) => s.id)).toEqual(ru.map((s) => s.id));
            sections.forEach((section, i) => {
                expect(section.title.trim()).not.toBe('');
                expect(section.paragraphs).toHaveLength(ru[i].paragraphs.length);
                section.paragraphs.forEach((text) => expect(text.trim().length).toBeGreaterThan(40));
            });
        }
        // Each language is its own text, not a copy of another.
        expect(mailingsHelp('en')[0].title).not.toBe(ru[0].title);
        expect(mailingsHelp('lv')[0].title).not.toBe(mailingsHelp('en')[0].title);
    });
});
