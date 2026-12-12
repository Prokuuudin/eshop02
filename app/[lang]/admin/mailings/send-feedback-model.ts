/** These replies leave a send running or do not establish which messages went out. */
export function needsHistoryCheck(error: string | undefined): boolean {
    return error === 'network' || error === 'server_error' || error === 'internal_error'
        || error === 'in_progress' || error === 'mail_send_interrupted'
        || error === 'mail_send_outcome_unknown' || error === 'idempotency_conflict';
}

export function sendOutcome(accepted: number, cards: number, failed: number, unknown: number): 'unknown' | 'partial' | 'failed' | 'complete' | 'empty' {
    if (unknown > 0) return 'unknown';
    const sent = accepted + cards > 0;
    if (failed > 0) return sent ? 'partial' : 'failed';
    return sent ? 'complete' : 'empty';
}
