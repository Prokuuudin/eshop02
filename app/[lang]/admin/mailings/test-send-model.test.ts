import { describe, expect, it } from 'vitest';
import { testErrorMessage, testResultMessage } from './test-send-model';

const en = (_ru: string, english: string) => english;

describe('test letter wording (stage 5c)', () => {
    it('tells accepted, unknown and failed results apart', () => {
        expect(testResultMessage('smtp_accepted', null, en)).toMatchObject({ tone: 'ok' });
        expect(testResultMessage('smtp_unknown', null, en)).toMatchObject({ tone: 'warn', text: expect.stringContaining('may have left') });
        expect(testResultMessage('started', null, en).tone).toBe('warn');
        expect(testResultMessage('failed_confirmed', null, en).tone).toBe('error');
        expect(testResultMessage('not_started', null, en).text).toContain('did not start');
        expect(testResultMessage('skipped', 'test_address_revoked', en).text).toContain('removed from the list');
    });

    it('explains refusals and falls back to the editor wording for content errors', () => {
        expect(testErrorMessage({ error: 'test_rate_limited', windowMinutes: 15 }, en)).toContain('15 min');
        expect(testErrorMessage({ error: 'previous_test_unknown' }, en)).toContain('confirm');
        expect(testErrorMessage({ error: 'internal_error' }, en)).toContain('does not send a second letter');
        expect(testErrorMessage({ error: 'subject_required' }, en)).toBe('Enter the email subject.');
    });
});
