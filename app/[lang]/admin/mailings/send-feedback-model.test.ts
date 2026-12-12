import { describe, expect, it } from 'vitest';
import { needsHistoryCheck, sendOutcome } from './send-feedback-model';

describe('mailing feedback', () => {
    it.each(['network', 'server_error', 'internal_error', 'in_progress', 'mail_send_interrupted', 'mail_send_outcome_unknown', 'idempotency_conflict'])(
        'requires checking history after %s',
        (error) => expect(needsHistoryCheck(error)).toBe(true),
    );

    it.each([undefined, 'draft_conflict', 'no_recipients', 'invalid_document', 'forbidden'])(
        'leaves ordinary pre-send corrections available after %s',
        (error) => expect(needsHistoryCheck(error)).toBe(false),
    );

    it('does not present accepted email or a posted card as a complete send when an email outcome is unknown', () => {
        expect(sendOutcome(2, 1, 0, 1)).toBe('unknown');
        expect(sendOutcome(0, 0, 1, 1)).toBe('unknown');
    });

    it('distinguishes partial failure, full failure, no work and results in either channel', () => {
        expect(sendOutcome(2, 0, 1, 0)).toBe('partial');
        expect(sendOutcome(0, 1, 1, 0)).toBe('partial');
        expect(sendOutcome(0, 0, 1, 0)).toBe('failed');
        expect(sendOutcome(0, 0, 0, 0)).toBe('empty');
        expect(sendOutcome(1, 0, 0, 0)).toBe('complete');
        expect(sendOutcome(0, 1, 0, 0)).toBe('complete');
    });
});
