import { describe, expect, it } from 'vitest';
import { mailingsHelp } from './mailings-help';

describe('mailings help', () => {
    it('keeps the short contextual hints in every language', () => {
        const ru = mailingsHelp('ru');
        expect(ru).toHaveLength(2);
        for (const language of ['ru', 'en', 'lv'] as const) {
            const hints = mailingsHelp(language);
            expect(hints).toHaveLength(2);
            hints.forEach(hint => expect(hint.length).toBeLessThan(220));
        }
        const languages = ['ru', 'en', 'lv'] as const;
        expect(new Set(languages.flatMap(mailingsHelp)).size).toBe(6);
    });
});
