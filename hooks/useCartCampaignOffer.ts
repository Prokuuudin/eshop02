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
): CampaignOffer {
    const signature = JSON.stringify(
        items.map(({ id, quantity, selectedVariants }) => ({ id, quantity, variantKey: buildVariantKey(selectedVariants) }))
    );
    const [result, setResult] = useState<{ signature: string; offer: CampaignOffer } | null>(null);

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        void evaluateCampaignOffer(JSON.parse(signature), controller.signal)
            .then((offer) => {
                if (!controller.signal.aborted) setResult({ signature, offer: offer ?? EMPTY_OFFER });
            })
            .catch(() => {
                if (!controller.signal.aborted) setResult({ signature, offer: EMPTY_OFFER });
            });
        return () => controller.abort();
    }, [signature, enabled, revision]);

    return enabled && result?.signature === signature ? result.offer : EMPTY_OFFER;
}
