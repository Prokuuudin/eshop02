import { describe, expect, it } from 'vitest';
import { parseMailDraftContent } from '@/lib/mailings/saved-mail';
import { emptyMailDocument } from './editor/mail-editor-model';
import { emptyAccountCard } from './account-send-model';
import { parseMailingStart } from './mailing-model';
import { draftKey, draftMeaningful, marketingDraftContent, sendingLooksStale, serviceDraftContent, startFromDraft, type OpenedDraft } from './draft-model';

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
        // A copy without recipients (Д1) opens with the default audience.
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
});
