'use client';

import { useEffect, useState } from 'react';
import { useAdminLocale } from '@/lib/use-admin-locale';
import {
    BROADCAST_BANNER_MAX_BYTES, broadcastBannerLink, broadcastBannerMime, isBroadcastBannerName,
    type BroadcastBanner,
} from '@/lib/broadcast-banner';
import {
    BROADCAST_MAX_RECIPIENTS, EMPTY_ANALYTICS, getSegmentDescription, getSegmentLabel,
    type BroadcastAudienceChoice, type BroadcastRecipientList, type BroadcastResult, type CustomerRow,
    type MarketingAudienceSummaryData, type CustomerSort, type FilterTab,
    type Segment, type SegmentAnalytics,
} from './segment-model';

function useCustomerSegmentsPageState() {
    const { locale, l } = useAdminLocale();
    const segmentLabel = (segment: Segment | 'all') => getSegmentLabel(segment, l);
    const segmentDescription = (segment: Segment) => getSegmentDescription(segment, l);
    const sampleVars = {
        first_name: l('Иван', 'John', 'Jānis'),
        last_name: l('Петров', 'Smith', 'Bērziņš'),
        email: 'customer@example.com',
    };
    const unsubscribeText = 'Отписаться от рассылки / Unsubscribe / Atteikties no jaunumiem';
    const [customers, setCustomers] = useState<CustomerRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [counts, setCounts] = useState<Record<Segment, number>>({
        vip: 0,
        regular: 0,
        new: 0,
        inactive: 0,
    });
    const [analytics, setAnalytics] = useState<SegmentAnalytics>(EMPTY_ANALYTICS);
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [sort, setSort] = useState<CustomerSort>('lastOrderDate');
    const [direction, setDirection] = useState<'asc' | 'desc'>('desc');

    const [activeTab, setActiveTab] = useState<FilterTab>('all');
    const [search, setSearch] = useState('');

    // Broadcast state
    const [showBroadcast, setShowBroadcast] = useState(false);
    const [bSubject, setBSubject] = useState('');
    const [bBody, setBBody] = useState('');
    const [bTab, setBTab] = useState<'edit' | 'preview'>('edit');
    const [bBanner, setBBanner] = useState<BroadcastBanner | null>(null);
    const [bannerUploading, setBannerUploading] = useState(false);
    const [bannerError, setBannerError] = useState<'size' | 'format' | 'upload' | null>(null);
    const [mobilePreview, setMobilePreview] = useState(false);
    const [bSending, setBSending] = useState(false);
    const [bResult, setBResult] = useState<BroadcastResult | null>(null);
    // A marketing broadcast goes to everyone with a marketing basis unless the admin narrows it.
    const [bAudience, setBAudience] = useState<BroadcastAudienceChoice>('marketing_all');
    const [audienceSummary, setAudienceSummary] = useState<MarketingAudienceSummaryData | null>(null);
    const [audienceVersion, setAudienceVersion] = useState(0);
    // Picking by hand: the eligible recipients of «all subscribers» and the picked addresses.
    const [manualList, setManualList] = useState<BroadcastRecipientList | null>(null);
    const [manualError, setManualError] = useState(false);
    const [manualSelected, setManualSelected] = useState<Set<string>>(new Set());

    // Who a broadcast can reach, counted on the server by the rules the send uses. Read when the
    // panel opens and after each send; no polling.
    useEffect(() => {
        if (!showBroadcast) return;
        let cancelled = false;
        fetch('/api/admin/marketing-audience')
            .then((res) => (res.ok ? res.json() : null))
            .then((data: MarketingAudienceSummaryData | null) => { if (!cancelled && data) setAudienceSummary(data); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [showBroadcast, audienceVersion]);

    // Who can be picked by hand, listed by the server with the rules the send uses. Read when
    // the option is chosen and after each send; a picked address no longer listed is unpicked.
    useEffect(() => {
        if (!showBroadcast || bAudience !== 'manual') return;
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
    }, [showBroadcast, bAudience, audienceVersion]);

    const toggleManual = (email: string) => {
        setManualSelected((prev) => {
            const next = new Set(prev);
            if (next.has(email)) next.delete(email);
            else next.add(email);
            return next;
        });
    };
    // Everyone listed, even above the limit: the send is then blocked with a warning, the
    // selection is never cut down silently.
    const selectAllManual = () => setManualSelected(new Set(manualList?.recipients.map((r) => r.email) ?? []));
    const clearManual = () => setManualSelected(new Set());

    useEffect(() => {
        const timeout = window.setTimeout(() => {
            setDebouncedSearch(search.trim());
            setPage(1);
        }, 300);
        return () => window.clearTimeout(timeout);
    }, [search]);

    useEffect(() => {
        let cancelled = false;
        queueMicrotask(() => {
            if (!cancelled) {
                setLoading(true);
                setFetchError(null);
            }
        });
        const params = new URLSearchParams({ page: String(page), pageSize: '50', sort, direction });
        if (activeTab !== 'all') params.set('segment', activeTab);
        if (debouncedSearch) params.set('search', debouncedSearch);
        fetch(`/api/admin/customers?${params}`)
            .then(async (res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = (await res.json()) as {
                    customers: CustomerRow[];
                    total: number;
                    totalPages: number;
                    counts: Record<Segment, number>;
                    analytics: SegmentAnalytics;
                };
                if (cancelled) return;
                const rows: CustomerRow[] = data.customers;
                setCustomers(rows);
                setTotal(data.total);
                setTotalPages(data.totalPages);
                setCounts(data.counts);
                setAnalytics(data.analytics);
            })
            .catch((err: unknown) => {
                if (cancelled) return;
                setFetchError(
                    err instanceof Error
                        ? err.message
                        : l('Ошибка загрузки', 'Loading error', 'Ielādes kļūda')
                );
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [activeTab, debouncedSearch, page, sort, direction, l]);

    const changeSort = (nextSort: CustomerSort) => {
        setPage(1);
        if (sort === nextSort) setDirection((value) => (value === 'asc' ? 'desc' : 'asc'));
        else {
            setSort(nextSort);
            setDirection(nextSort === 'email' ? 'asc' : 'desc');
        }
    };

    const sortMark = (column: CustomerSort) =>
        sort === column ? (direction === 'asc' ? ' ↑' : ' ↓') : '';

    // Recipients for broadcast = the chosen audience (segment tab without the search, or a list),
    // after basis, opt-out and one-per-address: the number the server will send to.
    // Picked by hand: the picked addresses (the server selects them again by the list rules).
    const broadcastAudienceKey = bAudience === 'segment' ? activeTab : bAudience === 'manual' ? 'marketing_all' : bAudience;
    const broadcastAudienceCount = audienceSummary?.audiences[broadcastAudienceKey] ?? null;
    const broadcastRecipientCount = bAudience === 'manual' ? manualSelected.size : (broadcastAudienceCount?.eligible ?? 0);
    const broadcastCountReady = bAudience === 'manual' ? manualList !== null : broadcastAudienceCount !== null;

    const tabs: FilterTab[] = ['all', 'vip', 'regular', 'new', 'inactive'];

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
            const result = await response.json();
            if (!response.ok || typeof result.name !== 'string' || !isBroadcastBannerName(result.name)) {
                setBannerError(result.error === 'unsupported_file_type' ? 'format' : 'upload');
                return;
            }
            selectBanner(result.name);
        } catch {
            setBannerError('upload');
        } finally {
            setBannerUploading(false);
        }
    };

    const selectBanner = (name: string) => {
        setBBanner((previous) => ({ name, alt: previous?.alt ?? '', link: previous?.link ?? '' }));
        setBannerError(null);
    };

    const removeBanner = () => {
        setBBanner(null);
        setBannerError(null);
    };
    const bannerLink = bBanner ? broadcastBannerLink(bBanner.link) : '';
    const bannerReady = !bannerUploading && (!bBanner || (!!bBanner.alt.trim() && bannerLink !== null));

    const sendBroadcast = async () => {
        if (!bSubject.trim() || !bBody.trim() || !bannerReady) return;

        setBSending(true);
        setBResult(null);
        try {
            const res = await fetch('/api/admin/broadcast', {
                method: 'POST',
                // A key per click: a technical retry is replayed, not sent twice.
                headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
                body: JSON.stringify({
                    audience: bAudience === 'segment'
                        ? { segment: activeTab === 'all' ? undefined : activeTab }
                        : bAudience === 'manual'
                          ? { list: 'marketing_all', emails: [...manualSelected] }
                          : { list: bAudience },
                    subject: bSubject,
                    body: bBody,
                    ...(bBanner ? { banner: bBanner } : {}),
                }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = (await res.json()) as BroadcastResult;
            setBResult(data);
        } catch {
            setBResult({ sent: 0, failed: broadcastRecipientCount, failedEmails: [] });
        } finally {
            setBSending(false);
            setAudienceVersion((v) => v + 1);
        }
    };

    const sendButtonLabel = bSending
        ? l(
              `Отправка (${broadcastRecipientCount} писем)...`,
              `Sending (${broadcastRecipientCount} emails)...`,
              `Sūta (${broadcastRecipientCount} e-pasti)...`
          )
        : l(
              `Отправить: ${broadcastRecipientCount}`,
              `Send to ${broadcastRecipientCount}`,
              `Nosūtīt: ${broadcastRecipientCount}`
          );

    const canSend =
        !bSending &&
        bannerReady &&
        !!bSubject.trim() &&
        !!bBody.trim() &&
        broadcastCountReady &&
        broadcastRecipientCount > 0 &&
        broadcastRecipientCount <= BROADCAST_MAX_RECIPIENTS;


    return {
        locale,
        l,
        segmentLabel,
        segmentDescription,
        sampleVars,
        unsubscribeText,
        customers,
        setCustomers,
        loading,
        setLoading,
        fetchError,
        setFetchError,
        total,
        setTotal,
        page,
        setPage,
        totalPages,
        setTotalPages,
        counts,
        setCounts,
        analytics,
        setAnalytics,
        debouncedSearch,
        setDebouncedSearch,
        sort,
        setSort,
        direction,
        setDirection,
        activeTab,
        setActiveTab,
        search,
        setSearch,
        showBroadcast,
        setShowBroadcast,
        bSubject,
        setBSubject,
        bBody,
        setBBody,
        bTab,
        setBTab,
        bBanner,
        setBBanner,
        bannerUploading,
        bannerError,
        bannerLink,
        uploadBanner,
        selectBanner,
        removeBanner,
        mobilePreview,
        setMobilePreview,
        bSending,
        setBSending,
        bResult,
        setBResult,
        changeSort,
        sortMark,
        broadcastRecipientCount,
        broadcastAudienceCount,
        broadcastCountReady,
        manualList,
        manualError,
        manualSelected,
        toggleManual,
        selectAllManual,
        clearManual,
        bAudience,
        setBAudience,
        audienceSummary,
        tabs,
        sendBroadcast,
        sendButtonLabel,
        canSend,
    };
}

export function useCustomerSegmentsPage(): ReturnType<typeof useCustomerSegmentsPageState> {
    return useCustomerSegmentsPageState();
}

