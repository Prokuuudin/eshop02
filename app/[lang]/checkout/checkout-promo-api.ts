import type { CampaignResult } from '@/lib/promo-campaigns';

type CheckoutPromoItem = {
    id: string;
    quantity: number;
    /** Identical products are counted by product and variant, see buildVariantKey. */
    variantKey?: string;
};

/** Indexes in the gift fields refer to the evaluated items. */
export type CampaignOffer = Pick<CampaignResult, 'discount' | 'freeShipping' | 'campaignName' | 'lineDiscounts' | 'giftRules' | 'lineTerms' | 'giftHints'>;

export type PromoValidation = {
    valid: boolean;
    discount?: number;
    code?: string;
};

export async function evaluateCampaignOffer(
    items: CheckoutPromoItem[],
    signal?: AbortSignal
): Promise<CampaignOffer | null> {
    const response = await fetch('/api/promo/campaigns/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
        signal,
    });
    if (!response.ok) return null;

    const result = await response.json() as Partial<CampaignOffer>;
    return {
        discount: Math.max(0, Number(result.discount) || 0),
        freeShipping: result.freeShipping === true,
        campaignName: result.campaignName,
        ...(Array.isArray(result.lineDiscounts) ? { lineDiscounts: result.lineDiscounts } : {}),
        ...(Array.isArray(result.giftRules) ? { giftRules: result.giftRules } : {}),
        ...(Array.isArray(result.lineTerms) ? { lineTerms: result.lineTerms } : {}),
        ...(Array.isArray(result.giftHints) ? { giftHints: result.giftHints } : {}),
    };
}

export async function validatePromoCode(input: {
    code: string;
    email: string;
    items: CheckoutPromoItem[];
}): Promise<PromoValidation> {
    const response = await fetch('/api/promo/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
    });
    return response.json() as Promise<PromoValidation>;
}
