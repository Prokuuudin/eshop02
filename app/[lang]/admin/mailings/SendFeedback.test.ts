import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SendErrorNotice, SendResultNotice } from './SendFeedback';

const locale = vi.hoisted(() => ({ index: 0 }));
vi.mock('@/lib/use-admin-locale', () => ({
    useAdminLocale: () => ({ l: (...labels: string[]) => labels[locale.index] }),
}));
vi.mock('@/components/LocalizedLink', () => ({
    default: ({ children, ...props }: { href: string; children: ReactNode }) => createElement('a', props, children),
}));

describe('mailing feedback in the operator interface', () => {
    it.each([
        [0, 'Проверить в истории', 'Открыть историю'],
        [1, 'Check in history', 'Open history'],
        [2, 'Pārbaudīt vēsturē', 'Atvērt vēsturi'],
    ])('links to history after an ambiguous reply and a completed send in locale %s', (index, check, open) => {
        locale.index = index;
        const error = renderToStaticMarkup(createElement(SendErrorNotice, { error: { error: 'server_error' } }));
        const success = renderToStaticMarkup(createElement(SendResultNotice, { accepted: 1, cards: 2, failed: 0, unknown: 0 }));
        expect(error).toContain('role="alert"');
        expect(error).toContain('href="/admin/mailings/history"');
        expect(error).toContain(`>${check}</a>`);
        expect(success).toContain('href="/admin/mailings/history"');
        expect(success).toContain(`>${open}</a>`);
    });

    it('separates accepted emails, posted cards and uncertain emails', () => {
        locale.index = 0;
        const result = renderToStaticMarkup(createElement(SendResultNotice, { accepted: 1, cards: 2, failed: 3, unknown: 4 }));
        expect(result).toContain('Писем принято почтовой службой — 1. Получение и прочтение не подтверждены.');
        expect(result).toContain('Уведомлений размещено в личном кабинете — 2.');
        expect(result).toContain('Писем не отправлено — 3.');
        expect(result).toContain('Писем с неизвестным исходом — 4.');
        expect(result).toContain('Проверить в истории');
    });

    it('handles a known failure to save a draft as a correction before sending', () => {
        locale.index = 0;
        const result = renderToStaticMarkup(createElement(SendErrorNotice, { error: { error: 'draft_not_saved' } }));
        expect(result).toContain('Сохраните его');
        expect(result).not.toContain('/history');
    });
});
