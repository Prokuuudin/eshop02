/**
 * Why a mailing cannot be sent or scheduled yet: one list for both buttons. A button is available
 * only while its list is empty. These are hints: the server checks everything again when the
 * mailing is created and right before it is sent.
 */
import type { MailHint } from './editor/mail-editor-model';
import type { ResolvedScheduleTime } from './scheduled/model';

/** An automatic count of recipients, always about the audience chosen now. */
export type AudienceCount = 'counting' | 'failed' | { recipients: number; overLimit: boolean };

/** The audience as a reason. `allowEmpty`: a schedule recounts at send time, so nobody today does not block it. */
export function audienceBlocker(chosen: boolean, count: AudienceCount, allowEmpty = false): MailHint | null {
    if (!chosen) return { error: 'audience_required' };
    if (count === 'failed') return { error: 'audience_failed' };
    if (count === 'counting') return { error: 'audience_counting' };
    if (count.overLimit) return { error: 'too_many_recipients' };
    return count.recipients === 0 && !allowEmpty ? { error: 'no_recipients' } : null;
}

const WAITING = new Set(['audience_counting', 'attachments_uploading']);

/**
 * In the order of the form. What finishes by itself (a count, an upload) is named only when
 * nothing needs the administrator. `time`: undefined without a schedule, null while not chosen.
 */
export function mailingBlockers({ content, audience, confirmed = true, uploading = false, time }: {
    content: MailHint[]; audience: MailHint | null; confirmed?: boolean; uploading?: boolean; time?: ResolvedScheduleTime | null;
}): MailHint[] {
    const reasons: MailHint[] = [...content];
    if (uploading) reasons.push({ error: 'attachments_uploading' });
    if (audience) reasons.push(audience);
    if (!confirmed) reasons.push({ error: 'service_confirm' });
    if (time === null) reasons.push({ error: 'time_required' });
    else if (time && 'error' in time) reasons.push({ error: time.error });
    const toCorrect = reasons.filter(({ error }) => !WAITING.has(error));
    return toCorrect.length ? toCorrect : reasons;
}
