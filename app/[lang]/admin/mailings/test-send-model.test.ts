import { describe, expect, it } from 'vitest';
import { testAddressEmptyHint, testAddressLoadError, testErrorMessage, testResultMessage } from './test-send-model';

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

describe('test address guidance', () => {
    it.each([
        [0, 'ответственн', 'назначьте его себе', 'Войдите снова'],
        [1, 'administrator responsible for mailings', 'assign it to yourself', 'Sign in again'],
        [2, 'atbildīgo administratoru', 'piešķiriet to sev', 'Piesakieties vēlreiz'],
    ])('gives the correct next step when addresses are empty or inaccessible in locale %s', (index, ask, assign, signIn) => {
        const l = (...variants: string[]) => variants[index];
        expect(testAddressEmptyHint(false, l)).toContain(ask);
        expect(testAddressEmptyHint(true, l)).toContain(assign);
        expect(testAddressLoadError(403, l)).toContain(ask);
        expect(testAddressLoadError(401, l)).toContain(signIn);
        expect(testAddressLoadError(500, l)).not.toBe(testAddressEmptyHint(false, l));
    });
});
