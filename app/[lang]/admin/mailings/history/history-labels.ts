/** An attempt that never reached SMTP is stored as a confirmed failure with this code. */
export const SMTP_NOT_CALLED = 'smtp_not_called';

/** Label key for one delivery attempt: the stored outcome, except when SMTP was never called. */
export function attemptLabelKey(attempt: { outcome: string | null; errorCode?: string | null }): string | null {
    return attempt.errorCode === SMTP_NOT_CALLED ? 'send_not_started' : attempt.outcome;
}

export type HistoryOutcome = { accepted: number; posted: number; failed: number; unknown: number; waiting: number; skipped: number };

/**
 * The main result of a send for the history list: emails accepted by SMTP (not a confirmed
 * delivery), notices posted to the account, failed or not started, outcome unknown, still waiting, and excluded.
 * The per-status and per-reason breakdown stays in «Подробнее».
 */
export function historyOutcome(groups: readonly { status: string; count: number }[]): HistoryOutcome {
    const outcome: HistoryOutcome = { accepted: 0, posted: 0, failed: 0, unknown: 0, waiting: 0, skipped: 0 };
    for (const { status, count } of groups) {
        if (status === 'smtp_accepted') outcome.accepted += count;
        else if (status === 'app_created') outcome.posted += count;
        else if (status === 'failed_confirmed' || status === 'not_started') outcome.failed += count;
        else if (status === 'smtp_unknown') outcome.unknown += count;
        else if (status === 'pending' || status === 'started') outcome.waiting += count;
        else if (status === 'skipped') outcome.skipped += count;
    }
    return outcome;
}
