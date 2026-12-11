'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    BROADCAST_BANNER_MAX_BYTES, broadcastBannerLink, broadcastBannerMime, isBroadcastBannerName,
    type BroadcastBanner,
} from '@/lib/broadcast-banner';
import {
    BROADCAST_MAX_RECIPIENTS,
    type BroadcastRecipientList, type BroadcastResult, type MarketingAudienceSummaryData,
} from '../customers/segments/segment-model';
import type { MarketingAudienceChoice, MarketingSegmentChoice } from './mailing-model';

type ComposerStart = { audience: MarketingAudienceChoice; segment: MarketingSegmentChoice };
export type BannerLibrary = { status: 'loading' | 'error' } | { status: 'ready'; files: { name: string; createdAt: string }[] };

/**
 * State of the «Рекламное письмо» scenario. Same requests and rules as the Segments broadcast
 * panel: /api/admin/marketing-audience for counts, /api/admin/broadcast/recipients for picking by
 * hand, /api/admin/broadcast (with an Idempotency-Key per click) for the send.
 */
function useMarketingEmailComposerState(start: ComposerStart) {
    const [subject, setSubject] = useState('');
    const [body, setBody] = useState('');
    const [banner, setBanner] = useState<BroadcastBanner | null>(null);
    const [bannerUploading, setBannerUploading] = useState(false);
    const [bannerError, setBannerError] = useState<'size' | 'format' | 'upload' | null>(null);
    const [library, setLibrary] = useState<BannerLibrary | null>(null);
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

    const loadLibrary = useCallback(async () => {
        setLibrary({ status: 'loading' });
        try {
            const response = await fetch('/api/admin/media?purpose=broadcast-banner', { cache: 'no-store' });
            if (!response.ok) throw new Error('Banner list unavailable');
            const { files } = await response.json() as { files: { name: string; createdAt: string }[] };
            setLibrary({ status: 'ready', files: files.filter(({ name }) => isBroadcastBannerName(name)) });
        } catch {
            setLibrary({ status: 'error' });
        }
    }, []);
    const toggleLibrary = () => {
        if (library) setLibrary(null);
        else void loadLibrary();
    };

    const selectBanner = (name: string) => {
        setBanner((previous) => ({ name, alt: previous?.alt ?? '', link: previous?.link ?? '' }));
        setBannerError(null);
    };
    const removeBanner = () => {
        setBanner(null);
        setBannerError(null);
    };
    const uploadBanner = async (file: File) => {
        setBannerError(null);
        if (file.size > BROADCAST_BANNER_MAX_BYTES) {
            setBannerError('size');
            return;
        }
        if (!broadcastBannerMime(file.type) || !file.size) {
            setBannerError('format');
            return;
        }
        setBannerUploading(true);
        try {
            const form = new FormData();
            form.append('file', file);
            form.append('purpose', 'broadcast-banner');
            const response = await fetch('/api/admin/content/upload', { method: 'POST', body: form });
            const uploaded = await response.json();
            if (!response.ok || typeof uploaded.name !== 'string' || !isBroadcastBannerName(uploaded.name)) {
                setBannerError(uploaded.error === 'unsupported_file_type' ? 'format' : 'upload');
                return;
            }
            selectBanner(uploaded.name);
            // An open list of uploaded banners shows the new one at once.
            if (library) void loadLibrary();
        } catch {
            setBannerError('upload');
        } finally {
            setBannerUploading(false);
        }
    };
    const bannerLink = banner ? broadcastBannerLink(banner.link) : '';
    const bannerReady = !bannerUploading && (!banner || (!!banner.alt.trim() && bannerLink !== null));

    const send = async () => {
        if (sendingRef.current || !subject.trim() || !body.trim() || !bannerReady) return;
        sendingRef.current = true;
        setSending(true);
        setResult(null);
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
                    subject,
                    body,
                    ...(banner ? { banner } : {}),
                }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            setResult(await res.json() as BroadcastResult);
        } catch {
            setResult({ sent: 0, failed: recipientCount, failedEmails: [] });
        } finally {
            sendingRef.current = false;
            setSending(false);
            setVersion((v) => v + 1);
        }
    };

    const canSend = !sending && bannerReady && !!subject.trim() && !!body.trim() && countReady
        && recipientCount > 0 && recipientCount <= BROADCAST_MAX_RECIPIENTS;

    return {
        subject, setSubject, body, setBody,
        banner, setBanner, bannerUploading, bannerError, bannerLink, library, toggleLibrary,
        uploadBanner, selectBanner, removeBanner,
        audience, setAudience, segment, setSegment, summary,
        manualList, manualError, manualSelected, toggleManual, selectAllManual, clearManual,
        recipientCount, countReady, sending, result, send, canSend,
    };
}

export type MarketingEmailComposerState = ReturnType<typeof useMarketingEmailComposerState>;

export function useMarketingEmailComposer(start: ComposerStart): MarketingEmailComposerState {
    return useMarketingEmailComposerState(start);
}
