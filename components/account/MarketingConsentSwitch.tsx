'use client';
import React from 'react';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/lib/use-translation';

type State = { consent: boolean; blocked: boolean };

/**
 * Marketing email consent, separate from the internal store notifications above it:
 * changing one never changes the other. An administrator's block cannot be lifted here.
 */
export default function MarketingConsentSwitch(): React.ReactElement | null {
    const { t } = useTranslation();
    const [state, setState] = React.useState<State | null>(null);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');

    React.useEffect(() => {
        let cancelled = false;
        fetch('/api/notifications/preferences')
            .then((res) => (res.ok ? res.json() : null))
            .then((data: { marketingConsent?: boolean; marketingBlocked?: boolean } | null) => {
                if (!cancelled && data) setState({ consent: data.marketingConsent === true, blocked: data.marketingBlocked === true });
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    if (!state) return null;

    const change = async (consent: boolean) => {
        setSaving(true);
        setError('');
        try {
            const res = await fetch('/api/notifications/preferences', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ marketingConsent: consent }),
            });
            const data = await res.json().catch(() => ({})) as { marketingConsent?: boolean; marketingBlocked?: boolean; error?: string };
            if (res.status === 409 && data.error === 'marketing_blocked') {
                setState({ consent: false, blocked: true });
            } else if (!res.ok) {
                setError(t('notifications.marketing.error'));
            } else {
                setState({ consent: data.marketingConsent === true, blocked: data.marketingBlocked === true });
            }
        } catch {
            setError(t('notifications.marketing.error'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="notifications__marketing border-b border-gray-200 px-5 py-4 dark:border-gray-700">
            <label htmlFor="marketing-consent" className="flex cursor-pointer items-start justify-between gap-4">
                <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">{t('notifications.marketing.title')}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{t('auth.marketingConsent')}</span>
                </span>
                <Switch
                    id="marketing-consent"
                    checked={state.consent}
                    disabled={saving || state.blocked}
                    onCheckedChange={(checked) => void change(checked)}
                />
            </label>
            {state.blocked && (
                <p className="notifications__marketing-blocked mt-2 text-xs text-amber-700 dark:text-amber-300">
                    {t('notifications.marketing.blocked')}
                </p>
            )}
            {!state.blocked && (
                <p className="mt-2 text-xs text-muted-foreground">{t('notifications.marketing.withdrawHint')}</p>
            )}
            {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
        </div>
    );
}
