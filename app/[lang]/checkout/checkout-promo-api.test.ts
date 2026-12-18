import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateCampaignOffer, validatePromoCode } from './checkout-promo-api';

afterEach(() => vi.unstubAllGlobals());

describe('checkout promo api', () => {
    it('normalizes a campaign offer and forwards its items', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ discount: -5, freeShipping: true, campaignName: 'Summer' }),
        });
        vi.stubGlobal('fetch', fetchMock);

        await expect(evaluateCampaignOffer([{ id: 'p1', quantity: 2 }])).resolves.toEqual({
            discount: 0,
            freeShipping: true,
            campaignName: 'Summer',
        });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
            items: [{ id: 'p1', quantity: 2 }],
        });
    });

    it('keeps the free units and hints of a gift campaign and drops malformed ones', async () => {
        const gift = {
            discount: 8, freeShipping: false, campaignName: 'Gift',
            lineDiscounts: [{ index: 1, campaignId: 'g', discountedUnits: 1, discount: 8 }],
            giftRules: [{ index: 0, rules: [] }, { index: 1, rules: [] }],
            giftHints: [{ campaignId: 'g', giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, missingUnits: 2 }],
        };
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => gift });
        vi.stubGlobal('fetch', fetchMock);
        await expect(evaluateCampaignOffer([{ id: 'p1', quantity: 2, variantKey: '[["Size","S"]]' }])).resolves.toEqual(gift);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).items[0].variantKey).toBe('[["Size","S"]]');

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ discount: 8, lineDiscounts: 'x', giftRules: null, giftHints: {} }) }));
        await expect(evaluateCampaignOffer([])).resolves.toEqual({ discount: 8, freeShipping: false, campaignName: undefined });
    });

    it('returns no campaign offer for an unsuccessful response', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
        await expect(evaluateCampaignOffer([])).resolves.toBeNull();
    });

    it('returns the promo validation response', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            json: async () => ({ valid: true, discount: 10, code: 'SAVE10' }),
        }));
        await expect(validatePromoCode({ code: 'save10', email: 'a@b.test', items: [] }))
            .resolves.toEqual({ valid: true, discount: 10, code: 'SAVE10' });
    });
});
