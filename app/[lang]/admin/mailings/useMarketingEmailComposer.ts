'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { MailDocument } from '@/lib/mailings/document';
import {
    BROADCAST_MAX_RECIPIENTS,
    type BroadcastRecipientList, type BroadcastResult, type MarketingAudienceSummaryData,
} from '../customers/segments/segment-model';
import type { MarketingAudienceChoice, MarketingSegmentChoice } from './mailing-model';
import { draftHasContent, emptyMailDocument, validateForSend, type MailDocumentUpdate, type MailHint } from './editor/mail-editor-model';
import { useMailImages } from './editor/useMailImages';

type ComposerStart = { audience: MarketingAudienceChoice; segment: MarketingSegmentChoice };
/** A refusal of the send (server response or a check before it), shown as a message. */
export type MailSendError = MailHint;

/**
 * State of the «Рекламное письмо» scenario. Same requests and rules as before:
 * /api/admin/marketing-audience for counts, /api/admin/broadcast/recipients for picking by hand,
 * /api/admin/broadcast (with an Idempotency-Key per click) for the send. The content is a
 * MailDocument (stage 3b), sent as `content`; the server validates and renders it again.
 */
function useMarketingEmailComposerState(start: ComposerStart) {
    const [subject, setSubjectState] = useState('');
    const [doc, setDocState] = useState<MailDocument>(emptyMailDocument);
    // The draft last sent successfully (subject + content), so leaving after a send does not ask.
    const [sentDraft, setSentDraft] = useState<string | null>(null);
    const [sendError, setSendError] = useState<MailSendError | null>(null);
    const images = useMailImages();
    const [sending, setSending] = useState(false);
    // State updates are async: a ref stops a second click that lands before the re-render.
    const sendingRef = useRef(false);
    const [result, setResult] = useState<BroadcastResult | null>(null);
    const [audience, setAudience] = useState<MarketingAudienceChoice>(start.audience);
    const [segment, setSegment] = useState<MarketingSegmentChoice>(start.segment);
    const [summary, setSummary] = useState<MarketingAudienceSummaryData | null>(null);
    const [version, setVersion] = useState(0);
    const [manualList, setManualList] = useState<BroadcastRecipientList | null>(null);
    const [manualError, setManualError] = useState(false);
    const [manualSelected, setManualSelected] = useState<Set<string>>(new Set());

    // Counted on the server by the rules the send uses; read on open and after each send.
    useEffect(() => {
        let cancelled = false;
        fetch('/api/admin/marketing-audience')
            .then((res) => (res.ok ? res.json() : null))
            .then((data: MarketingAudienceSummaryData | null) => { if (!cancelled && data) setSummary(data); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [version]);

    useEffect(() => {
        if (audience !== 'manual') return;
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
    }, [audience, version]);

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

    const audienceKey = audience === 'segment' ? segment : audience === 'manual' ? 'marketing_all' : audience;
    const audienceCount = summary?.audiences[audienceKey] ?? null;
    const recipientCount = audience === 'manual' ? manualSelected.size : (audienceCount?.eligible ?? 0);
    const countReady = audience === 'manual' ? manualList !== null : audienceCount !== null;

    const setSubject = (value: string) => { setSubjectState(value); setSendError(null); };
    const setDoc = (value: MailDocumentUpdate) => { setDocState(value); setSendError(null); };
    // Empty preheader is left out of the document that is sent.
    const docForSend = useMemo<MailDocument>(() => {
        const { preheader, ...rest } = doc;
        return preheader?.trim() ? { ...rest, preheader: preheader.trim() } : rest;
    }, [doc]);
    const validation = useMemo(() => validateForSend(subject, docForSend), [subject, docForSend]);
    const draftKey = useMemo(() => JSON.stringify([subject.trim(), docForSend]), [subject, docForSend]);
    // Unsent content: leaving the page asks first. An empty form or the letter just sent is not.
    const dirty = draftHasContent(subject, docForSend) && draftKey !== sentDraft;

    const send = async () => {
        if (sendingRef.current) return;
        if (validation) {
            setSendError(validation);
            return;
        }
        sendingRef.current = true;
        setSending(true);
        setResult(null);
        setSendError(null);
        try {
            const res = await fetch('/api/admin/broadcast', {
                method: 'POST',
                // A key per click: a technical retry is replayed, not sent twice.
                headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
                body: JSON.stringify({
                    audience: audience === 'segment'
                        ? { segment: segment === 'all' ? undefined : segment }
                        : audience === 'manual'
                          ? { list: 'marketing_all', emails: [...manualSelected] }
                          : { list: audience },
                    subject: subject.trim(),
                    content: docForSend,
                }),
            });
            const data = await res.json().catch(() => ({})) as Record<string, unknown>;
            if (!res.ok) {
                setSendError({
                    error: typeof data.error === 'string' ? data.error : 'server_error',
                    path: typeof data.path === 'string' ? data.path : undefined,
                    reason: typeof data.reason === 'string' ? data.reason : undefined,
                    max: typeof data.max === 'number' ? data.max : undefined,
                });
                return;
            }
            setResult(data as unknown as BroadcastResult);
            setSentDraft(draftKey);
        } catch {
            setSendError({ error: 'network' });
        } finally {
            sendingRef.current = false;
            setSending(false);
            setVersion((v) => v + 1);
        }
    };

    const canSend = !sending && !validation && countReady && recipientCount > 0 && recipientCount <= BROADCAST_MAX_RECIPIENTS;

    return {
        subject, setSubject, doc, setDoc, docForSend, validation, dirty, sendError, images,
        audience, setAudience, segment, setSegment, summary,
        manualList, manualError, manualSelected, toggleManual, selectAllManual, clearManual,
        recipientCount, countReady, sending, result, send, canSend,
    };
}

export type MarketingEmailComposerState = ReturnType<typeof useMarketingEmailComposerState>;

export function useMarketingEmailComposer(start: ComposerStart): MarketingEmailComposerState {
    return useMarketingEmailComposerState(start);
}
