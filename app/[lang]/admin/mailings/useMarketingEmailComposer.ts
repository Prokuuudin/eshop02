'use client';

import { useEffect, useRef, useState } from 'react';
import { useCampaignKey } from './campaign-key';
import { needsHistoryCheck } from './send-feedback-model';
import {
    BROADCAST_MAX_RECIPIENTS,
    type BroadcastRecipientList, type BroadcastResult, type MarketingAudienceSummaryData,
} from '../customers/segments/segment-model';
import type { MarketingAudienceChoice, MarketingSegmentChoice, PromoFilter } from './mailing-model';
import { audienceBlocker, mailingBlockers, type AudienceCount } from './mailing-blockers';
import type { MailHint } from './editor/mail-editor-model';
import { useMailDraft } from './editor/useMailDraft';
import { useAccountSend } from './useAccountSend';
import type { DraftSendBridge } from './useDraftPersistence';
import type { MailDocument } from '@/lib/mailings/document';
import type { MailDraftContent } from '@/lib/mailings/saved-mail';

/**
 * `audience` null: none chosen yet — a copy without recipients (Д1) or a mailing from a template
 * (stage 4c). The administrator must choose it; nothing is preselected and nothing can be sent.
 */
type ComposerStart = { audience: MarketingAudienceChoice | null; segment: MarketingSegmentChoice; promoFilter: PromoFilter };
/** The saved content of an opened draft (stage 4b) and the send through it. */
type ComposerDraft = { content: MailDraftContent | null; send: DraftSendBridge };
/** A refusal of the send (server response or a check before it), shown as a message. */
export type MailSendError = MailHint;

/**
 * State of «Рекламная рассылка». The audience decides the existing mechanism (Р2), the
 * administrator does not choose it: the broadcast audiences go to /api/admin/broadcast (email
 * only, an Idempotency-Key per click; counts from /api/admin/marketing-audience, picking by hand
 * from /api/admin/broadcast/recipients), «клиенты с аккаунтом» to /api/admin/notifications/send
 * with type promo (email and/or the account, attachments). One send uses one mechanism.
 */
function useMarketingEmailComposerState(start: ComposerStart, canMarketingEmail: boolean, saved: ComposerDraft) {
    const opened = saved.content;
    const draft = useMailDraft(opened ? { subject: opened.subject, doc: opened.document as MailDocument } : undefined);
    const [audience, setAudienceState] = useState<MarketingAudienceChoice | null>(start.audience);
    const setAudience = (value: MarketingAudienceChoice) => setAudienceState(value);
    const viaAccounts = audience === 'accounts';
    const account = useAccountSend({
        type: 'promo', draft, initialFilter: start.promoFilter, active: viaAccounts, draftSend: saved.send,
        initial: opened ? { selectedIds: opened.audience?.userIds ?? [], channel: opened.channel, card: opened.card, attachments: opened.attachments } : undefined,
    });

    // A refusal is shown while the content it was about is unchanged.
    const [sendError, setSendError] = useState<{ hint: MailSendError; key: string } | null>(null);
    const [sending, setSending] = useState(false);
    // State updates are async: a ref stops a second click that lands before the re-render.
    const sendingRef = useRef(false);
    const campaignKey = useCampaignKey();
    const [result, setResult] = useState<BroadcastResult | null>(null);
    const [segment, setSegment] = useState<MarketingSegmentChoice>(start.segment);
    const [summary, setSummary] = useState<MarketingAudienceSummaryData | null>(null);
    const [summaryFailed, setSummaryFailed] = useState(false);
    const [version, setVersion] = useState(0);
    const [manualList, setManualList] = useState<BroadcastRecipientList | null>(null);
    const [manualError, setManualError] = useState(false);
    const [manualSelected, setManualSelected] = useState<Set<string>>(() => new Set(opened?.audience?.emails ?? []));

    // Counted on the server by the rules the send uses; read on open and after each send.
    useEffect(() => {
        let cancelled = false;
        fetch('/api/admin/marketing-audience')
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json() as Promise<MarketingAudienceSummaryData>;
            })
            .then((data) => { if (!cancelled) { setSummary(data); setSummaryFailed(false); } })
            .catch(() => { if (!cancelled) setSummaryFailed(true); });
        return () => { cancelled = true; };
    }, [version]);

    useEffect(() => {
        if (audience !== 'manual' || !canMarketingEmail) return;
        let cancelled = false;
        fetch('/api/admin/broadcast/recipients?list=marketing_all')
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json() as Promise<BroadcastRecipientList>;
            })
            .then((data) => {
                if (cancelled) return;
                setManualList(data);
                setManualError(false);
                const listed = new Set(data.recipients.map((r) => r.email));
                setManualSelected((prev) => new Set([...prev].filter((email) => listed.has(email))));
            })
            .catch(() => { if (!cancelled) setManualError(true); });
        return () => { cancelled = true; };
    }, [audience, canMarketingEmail, version]);

    const toggleManual = (email: string) => {
        setManualSelected((prev) => {
            const next = new Set(prev);
            if (next.has(email)) next.delete(email);
            else next.add(email);
            return next;
        });
    };
    // Everyone listed, even above the limit: the send is then blocked, never cut down silently.
    const selectAllManual = () => setManualSelected(new Set(manualList?.recipients.map((r) => r.email) ?? []));
    const clearManual = () => setManualSelected(new Set());

    const audienceKey = audience === null ? null : audience === 'segment' ? segment : audience === 'manual' || audience === 'accounts' ? 'marketing_all' : audience;
    const audienceCount = audienceKey === null ? null : summary?.audiences[audienceKey] ?? null;
    const recipientCount = audience === 'manual' ? manualSelected.size : (audienceCount?.eligible ?? 0);
    const countFailed = audience === 'manual' ? manualError : summaryFailed;
    const countReady = !countFailed && (audience === 'manual' ? manualList !== null : audienceCount !== null);
    const retryCount = () => {
        // Forget the old numbers too: they must not look current while the count is repeated.
        setSummary(null);
        setManualList(null);
        setSummaryFailed(false);
        setManualError(false);
        setVersion((v) => v + 1);
    };
    const count: AudienceCount = countFailed ? 'failed' : !countReady ? 'counting'
        : { recipients: recipientCount, overLimit: recipientCount > BROADCAST_MAX_RECIPIENTS };
    // No audience, or nobody picked by hand: blocked until the administrator chooses.
    const chosen = audience !== null && (audience !== 'manual' || !countReady || manualSelected.size > 0);
    const broadcastBlockers = mailingBlockers({ content: draft.problems, audience: audienceBlocker(chosen, count) });
    // The picked addresses are left out: after a refused send the list is read again and drops
    // addresses no longer eligible, which must not hide the reason the send was refused.
    const inputKey = `${draft.key}|${audience}|${segment}`;
    const checkHistory = needsHistoryCheck(sendError?.hint.error);
    const shownError = sendError && (checkHistory || sendError.key === inputKey) ? sendError.hint : null;

    const sendBroadcast = async () => {
        if (sendingRef.current || checkHistory) return;
        if (broadcastBlockers.length) return;
        sendingRef.current = true;
        setSending(true);
        setResult(null);
        setSendError(null);
        let requested = false;
        try {
            // The form is saved first and the route sends that saved revision of the draft.
            const ref = await saved.send.prepare();
            if (!ref.ok) {
                setSendError({ hint: needsHistoryCheck(ref.hint.error) ? { error: 'draft_not_saved' } : ref.hint, key: inputKey });
                return;
            }
            const body = JSON.stringify({ draftId: ref.draftId, draftRevision: ref.draftRevision });
            let res: Response;
            try {
                requested = true;
                res = await fetch('/api/admin/broadcast', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': campaignKey(body) },
                    body,
                });
            } catch (error) {
                await saved.send.settle('network');
                throw error;
            }
            const data = await res.json().catch(() => ({})) as Record<string, unknown>;
            await saved.send.settle({ status: res.status, data });
            if (!res.ok || data.ok !== true) {
                setSendError({ key: inputKey, hint: {
                    error: typeof data.error === 'string' ? data.error : 'server_error',
                    path: typeof data.path === 'string' ? data.path : undefined,
                    reason: typeof data.reason === 'string' ? data.reason : undefined,
                    max: typeof data.max === 'number' ? data.max : undefined,
                } });
                return;
            }
            setResult(data as unknown as BroadcastResult);
            draft.markSent();
        } catch {
            setSendError({ key: inputKey, hint: { error: requested ? 'network' : 'draft_not_saved' } });
        } finally {
            sendingRef.current = false;
            setSending(false);
            setVersion((v) => v + 1);
        }
    };

    const broadcastCanSend = !sending && !checkHistory && broadcastBlockers.length === 0;
    const busy = viaAccounts ? account.sending : sending;
    const blockedError = checkHistory ? shownError : needsHistoryCheck(account.sendError?.error) ? account.sendError : null;

    return {
        draft, account, viaAccounts,
        audience, setAudience, segment, setSegment, summary,
        manualList, manualError, manualSelected, toggleManual, selectAllManual, clearManual,
        recipientCount, countReady, countFailed, retryCount, result, busy,
        sendError: blockedError ?? (viaAccounts ? account.sendError : shownError),
        /** Why the send button is not available; empty when it is. */
        blockers: viaAccounts ? account.blockers : broadcastBlockers,
        canSend: !blockedError && (viaAccounts ? account.canSend : broadcastCanSend),
        send: viaAccounts ? account.send : sendBroadcast,
        // The letter, the card or the attachments are unsent.
        dirty: draft.dirty || (viaAccounts && account.dirty),
    };
}

export type MarketingEmailComposerState = ReturnType<typeof useMarketingEmailComposerState>;

export function useMarketingEmailComposer(start: ComposerStart, canMarketingEmail: boolean, saved: ComposerDraft): MarketingEmailComposerState {
    return useMarketingEmailComposerState(start, canMarketingEmail, saved);
}
