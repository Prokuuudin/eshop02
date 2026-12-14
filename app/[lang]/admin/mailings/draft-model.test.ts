import { describe, expect, it } from 'vitest';
import { parseMailDraftContent } from '@/lib/mailings/saved-mail';
import { emptyMailDocument } from './editor/mail-editor-model';
import { emptyAccountCard } from './account-send-model';
import { parseMailingStart } from './mailing-model';
import {
    copyAudienceHint, copyDraftName, draftKey, draftMeaningful, draftStatusHint, draftStatusLabel, marketingDraftContent, sendingLooksStale,
    serviceDraftContent, startFromDraft, type OpenedDraft,
} from './draft-model';

const form = {
    subject: '', doc: emptyMailDocument(), type: 'promo' as const, channel: 'both' as const, card: emptyAccountCard(), attachments: [],
    audience: 'marketing_all' as const, segment: 'all' as const, emails: [], userIds: [], filter: 'all' as const,
};
const caps = { canOpen: true, canMarketingEmail: true, canNotify: true };

describe('draft content of the form', () => {
    it('keeps only the chosen audience and is valid draft content', () => {
        expect(marketingDraftContent({ ...form, audience: 'manual', emails: ['b@example.test', 'a@example.test'], userIds: ['u1'] }).audience)
            .toEqual({ kind: 'manual', emails: ['a@example.test', 'b@example.test'] });
        expect(marketingDraftContent({ ...form, audience: 'segment', segment: 'vip' }).audience).toEqual({ kind: 'segment', segment: 'vip' });
        expect(marketingDraftContent({ ...form, audience: 'accounts', userIds: ['u2', 'u1'], filter: 'promo_email' }).audience)
            .toEqual({ kind: 'accounts', userIds: ['u1', 'u2'], filter: 'promo_email' });
        const service = serviceDraftContent({ ...form, type: 'warning', userIds: ['u1'], filter: 'email' });
        expect(parseMailDraftContent('notification', service).ok).toBe(true);
        expect(parseMailDraftContent('marketing', marketingDraftContent(form)).ok).toBe(true);
    });

    it('no audience chosen (a copy, a mailing from a template) is saved as none — never as the default', () => {
        const content = marketingDraftContent({ ...form, audience: null, emails: ['a@example.test'], userIds: ['u1'] });
        expect(content.audience).toBeNull();
        expect(parseMailDraftContent('marketing', content).ok).toBe(true);
    });

    it('an empty form, an audience, a channel or a filter alone is not worth a draft', () => {
        expect(draftMeaningful(marketingDraftContent(form))).toBe(false);
        expect(draftMeaningful(marketingDraftContent({ ...form, audience: 'segment', segment: 'vip', channel: 'email' }))).toBe(false);
        expect(draftMeaningful(marketingDraftContent({ ...form, subject: ' x ' }))).toBe(true);
        expect(draftMeaningful(marketingDraftContent({ ...form, card: { ...emptyAccountCard(), title: 'T' } }))).toBe(true);
        expect(draftMeaningful(marketingDraftContent({ ...form, audience: 'manual', emails: ['a@example.test'] }))).toBe(true);
        expect(draftMeaningful(serviceDraftContent({ ...form, type: 'info', userIds: ['u1'], filter: 'all' }))).toBe(true);
        expect(draftMeaningful(marketingDraftContent(form), 'Name')).toBe(true);
    });

    it('compares a draft from the database (other key order) equal to the same form', () => {
        const content = marketingDraftContent({ ...form, subject: 'S' });
        const reordered = JSON.parse(JSON.stringify({ card: content.card, attachments: [], audience: content.audience, version: 1, type: 'promo', subject: 'S', channel: 'both', document: content.document }));
        expect(draftKey(' n ', reordered)).toBe(draftKey('n', content));
        expect(draftKey('n', { ...content, subject: 'T' })).not.toBe(draftKey('n', content));
    });
});

describe('startFromDraft', () => {
    const opened = (content: Partial<OpenedDraft['content']>, scenario: OpenedDraft['scenario'] = 'marketing'): OpenedDraft => ({
        id: 'd1', name: '', scenario, status: 'draft', revision: 1, updatedAt: '', updatedByName: '', sentAt: null, sendResult: null,
        content: { ...marketingDraftContent(form), ...content },
    });

    it('presets the scenario, audience, segment, type and filter of the draft', () => {
        const start = parseMailingStart({}, caps);
        expect(startFromDraft(start, opened({ audience: { kind: 'segment', segment: 'inactive' } }))).toMatchObject({ scenario: 'marketing', audience: 'segment', segment: 'inactive' });
        expect(startFromDraft(start, opened({ audience: { kind: 'accounts', userIds: [], filter: 'promo_app' } }))).toMatchObject({ audience: 'accounts', promoFilter: 'promo_app' });
        expect(startFromDraft(start, opened({ type: 'warning', audience: { kind: 'accounts', userIds: [], filter: 'email' } }, 'notification')))
            .toMatchObject({ scenario: 'notification', type: 'warning', serviceFilter: 'email' });
        // A copy without recipients (Д1): the start keeps the default, but the marketing form
        // (MailingCenter) starts with no audience chosen when the saved content has none.
        expect(startFromDraft(start, opened({ audience: null })).audience).toBe(start.audience);
    });
});

describe('sendingLooksStale', () => {
    it('a draft left sending for over 30 minutes', () => {
        const now = Date.parse('2026-12-12T12:00:00Z');
        expect(sendingLooksStale('sending', '2026-12-12T11:00:00Z', now)).toBe(true);
        expect(sendingLooksStale('sending', '2026-12-12T11:45:00Z', now)).toBe(false);
        expect(sendingLooksStale('sent', '2026-12-12T11:00:00Z', now)).toBe(false);
    });

    it('a long send is "not confirmed", never shown as unknown or as stopped', () => {
        const l = (ru: string) => ru;
        expect(draftStatusLabel('sending', l, true)).toBe('Отправка не подтверждена');
        expect(draftStatusLabel('sending', l, true)).not.toMatch(/неизвестен|прервана/u);
        expect(draftStatusHint('sending', l, true)).toMatch(/может ещё идти/u);
        expect(draftStatusLabel('unknown', l)).toBe('Результат неизвестен');
    });
});

describe('copyDraftName', () => {
    it('says whether the copy has an audience and what to do next', () => {
        const l = (ru: string) => ru;
        expect(copyAudienceHint(true, l)).toMatch(/перенесена.*проверьте/u);
        expect(copyAudienceHint(false, l)).toMatch(/нет получателей.*Выберите/u);
    });
    it('prefixes «Копия» and keeps the name limit', () => {
        const l = (ru: string) => ru;
        expect(copyDraftName(' Promo ', l)).toBe('Копия — Promo');
        expect(copyDraftName('', l)).toBe('Копия — Без названия');
        expect(copyDraftName('x'.repeat(200), l)).toHaveLength(120);
    });
});

describe('scheduled and finished draft labels', () => {
    it('keep readable text in every locale', () => {
        for (const index of [0, 1, 2]) {
            const pick = (...labels: string[]) => labels[index];
            for (const status of ['scheduled', 'finished']) {
                expect(draftStatusLabel(status, pick)).not.toContain('?');
                expect(draftStatusHint(status, pick)).not.toMatch(/\?/u);
            }
        }
        expect(draftStatusLabel('scheduled', (ru: string) => ru)).toBe('Запланирована');
    });
});
