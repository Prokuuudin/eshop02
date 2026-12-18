'use client';

import React from 'react';
import { useTranslation } from '@/lib/use-translation';
import { formatEuro, getLocaleFromLanguage } from '@/lib/utils';
import { giftHintText, giftUnitsText, type GiftUnits } from '@/lib/gift-offer-text';
import type { GiftHint } from '@/lib/promo-campaigns';

/** Free units of a cart or order line and what they save. */
export function GiftNote({ gift }: { gift: GiftUnits | null }): React.ReactElement | null {
    const { language } = useTranslation();
    if (!gift) return null;
    return (
        <p className="gift-note text-xs font-medium text-green-700 dark:text-green-400">
            {giftUnitsText(gift.units, language)}{' '}
            <span className="whitespace-nowrap">(−{formatEuro(gift.discount, getLocaleFromLanguage(language))})</span>
        </p>
    );
}

/** How many units are missing for the next gift. */
export function GiftHints({ hints }: { hints: GiftHint[] | undefined }): React.ReactElement | null {
    const { language } = useTranslation();
    if (!hints?.length) return null;
    return (
        <div role="status" className="gift-hints space-y-1 text-xs text-red-700 dark:text-red-400">
            {hints.map((hint) => (
                <p key={`${hint.campaignId}:${hint.index ?? ''}`}>{giftHintText(hint, language)}</p>
            ))}
        </div>
    );
}
