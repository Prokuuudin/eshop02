'use client';

import { useEffect, useState } from 'react';
import { evaluateCampaignOffer, type CampaignOffer } from '@/app/[lang]/checkout/checkout-promo-api';
import { buildVariantKey } from '@/lib/product-variants';
import type { SelectedVariant } from '@/data/products';

const EMPTY_OFFER: CampaignOffer = { discount: 0, freeShipping: false };

/** Offer for exactly these items; a change of `revision` asks the server again. */
export function useCartCampaignOffer(
    items: Array<{ id: string; quantity: number; selectedVariants?: SelectedVariant[] }>,
    enabled = true,
    revision = 0
): CampaignOffer & { evaluationStatus: 'pending' | 'ready' | 'failed' } {
    const signature = JSON.stringify(
        items.map(({ id, quantity, selectedVariants }) => ({ id, quantity, variantKey: buildVariantKey(selectedVariants) }))
    );
    const [result, setResult] = useState<{ signature: string; revision: number; offer: CampaignOffer | null } | null>(null);

    useEffect(() => {
        if (!enabled || items.length === 0) return;
        const controller = new AbortController();
        void evaluateCampaignOffer(JSON.parse(signature), controller.signal)
            .then((offer) => {
                if (!controller.signal.aborted) setResult({ signature, revision, offer });
            })
            .catch(() => {
                if (!controller.signal.aborted) setResult({ signature, revision, offer: null });
            });
        return () => controller.abort();
    }, [signature, enabled, revision, items.length]);

    if (!enabled || items.length === 0) return { ...EMPTY_OFFER, evaluationStatus: 'ready' };
    if (result?.signature !== signature || result.revision !== revision) return { ...EMPTY_OFFER, evaluationStatus: 'pending' };
    return result.offer ? { ...result.offer, evaluationStatus: 'ready' } : { ...EMPTY_OFFER, evaluationStatus: 'failed' };
}
