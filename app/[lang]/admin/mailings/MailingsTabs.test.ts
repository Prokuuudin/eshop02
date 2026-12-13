import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import Layout from './layout';
import { MailingsNavigationAccess, MailingsTabs } from './MailingsTabs';

const session = vi.hoisted(() => ({
    user: null as { platformRole: string; teamRole?: string } | null,
    locale: { index: 0, lang: 'ru' },
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/server-auth', () => ({ getServerUser: async () => session.user }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: vi.fn() }));
vi.mock('@/lib/mailings/draft-store', () => ({ SAVED_MAIL_TRANSACTION: {} }));
vi.mock('next/navigation', async (importOriginal) => ({
    ...await importOriginal<typeof import('next/navigation')>(),
    notFound: () => { throw new Error('not found'); },
    useParams: () => ({ lang: session.locale.lang }),
}));
vi.mock('@/lib/use-admin-locale', () => ({
    useAdminLocale: () => ({ l: (...labels: string[]) => labels[session.locale.index] }),
}));

describe('navigation to test addresses', () => {
    it.each([
        [0, 'ru', 'Тестовые адреса'],
        [1, 'en', 'Test addresses'],
        [2, 'lv', 'Testa adreses'],
    ])('offers the link to a platform admin and marks only its page current in %s', async (index, lang, label) => {
        session.user = { platformRole: 'admin' };
        session.locale = { index, lang };
        const html = renderToStaticMarkup(await Layout({ children: createElement(MailingsTabs, { current: 'test-addresses' }) }));
        const links = html.match(/<a\b[^>]*>[^<]*<\/a>/gu) ?? [];
        const current = links.filter(link => link.includes('aria-current="page"'));
        const href = `${lang === 'ru' ? '' : `/${lang}`}/admin/mailings/test-addresses`;
        expect(links).toHaveLength(5);
        expect(current).toHaveLength(1);
        expect(current[0]).toContain(`href="${href}"`);
        expect(current[0]).toContain(label);
    });

    it('keeps the active section and hides address management without the management right', () => {
        const html = renderToStaticMarkup(MailingsNavigationAccess({
            canManageAddresses: false,
            children: createElement(MailingsTabs, { current: 'history' }),
        }));
        expect(html).not.toContain('/test-addresses');
        expect(html.match(/<a\b[^>]*aria-current="page"[^>]*>/u)?.[0]).toContain('/admin/mailings/history');
    });

    it('shows the scheduled tab only when scheduling is enabled', () => {
        for (const canSchedule of [false, true]) {
            const html = renderToStaticMarkup(MailingsNavigationAccess({
                canManageAddresses: false, canSchedule,
                children: createElement(MailingsTabs, { current: 'scheduled' }),
            }));
            expect(html.includes('/admin/mailings/scheduled')).toBe(canSchedule);
            expect(html.includes('aria-current="page"')).toBe(canSchedule);
        }
    });

    it('preserves the server gate for the mailings centre', async () => {
        for (const user of [null, { platformRole: 'customer', teamRole: 'manager' }]) {
            session.user = user;
            await expect(Layout({ children: null })).rejects.toThrow('not found');
        }
    });
});
