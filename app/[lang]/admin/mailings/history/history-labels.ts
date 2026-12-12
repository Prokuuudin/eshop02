/** An attempt that never reached SMTP is stored as a confirmed failure with this code. */
export const SMTP_NOT_CALLED = 'smtp_not_called';

/** Label key for one delivery attempt: the stored outcome, except when SMTP was never called. */
export function attemptLabelKey(attempt: { outcome: string | null; errorCode?: string | null }): string | null {
    return attempt.errorCode === SMTP_NOT_CALLED ? 'send_not_started' : attempt.outcome;
}
