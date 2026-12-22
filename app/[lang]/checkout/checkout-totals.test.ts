import { describe, expect, it } from 'vitest';
import { calculateCheckoutTotals } from './checkout-totals';

const base = {
    vatModel: 'lines' as const,
    subtotal: 100,
    appliedPromo: undefined,
    appliedPromoDiscountPct: null,
    campaignDiscount: 0,
    freeShipping: true,
    deliveryMethod: 'courier' as const,
    bonusApplicable: false,
    bonusApplied: false,
    bonusBalance: 0,
    maxBonusSpendPercent: 20,
    earnItems: [{ price: 100, quantity: 1 }],
    earnConfig: { enabled: true, earnRatePercent: 0.5, minOrderForEarn: 0, maxEarnPerOrder: 0 },
};

describe('calculateCheckoutTotals', () => {
    it.each([
        [99.99, 10],
        [100, 0],
        [100.01, 0],
    ])('applies the €100 free-delivery threshold to checkout subtotal %s', (subtotal, deliveryFee) => {
        const totals = calculateCheckoutTotals({
            ...base,
            subtotal,
            freeShipping: false,
            deliveryMethod: 'courier_latvia',
        });
        expect(totals.deliveryFee).toBe(deliveryFee);
    });

    it('uses only discounted goods VAT in the fallback while preserving the amounts', () => {
        const input = { ...base, subtotal: 60.5, earnItems: [{ price: 60.5, quantity: 1 }],
            freeShipping: false, deliveryMethod: 'unisend' as const, bonusApplicable: true, bonusApplied: true,
            bonusBalance: 500, maxBonusSpendPercent: 100 };
        const goods = calculateCheckoutTotals({ ...input, vatModel: 'goods' });
        const lines = calculateCheckoutTotals({ ...input, vatModel: 'lines' });
        expect(goods).toMatchObject({ taxAmount: 10.5, finalGrandTotal: 57.5, bonusSpentPoints: 500 });
        expect(lines.taxAmount).toBe(9.98);
        expect({ ...goods, taxAmount: lines.taxAmount }).toEqual(lines);
    });

    it('uses the larger campaign discount and honors free shipping', () => {
        const totals = calculateCheckoutTotals({
            ...base,
            appliedPromo: 'SAVE10',
            appliedPromoDiscountPct: 10,
            campaignDiscount: 15,
        });

        expect(totals.discount).toBe(15);
        expect(totals.subtotalAfterDiscount).toBe(85);
        expect(totals.deliveryFee).toBe(0);
        expect(totals.finalGrandTotal).toBe(85);
    });

    it('caps bonus spending by balance and adjusts earned points', () => {
        const totals = calculateCheckoutTotals({
            ...base,
            bonusApplicable: true,
            bonusApplied: true,
            bonusBalance: 500,
        });

        expect(totals.bonusSpentPoints).toBe(500);
        expect(totals.bonusDiscount).toBe(5);
        expect(totals.finalGrandTotal).toBe(95);
        // 95.00 paid for goods → 0.5% → 47.5 → floored to 47.
        expect(totals.adjustedBonusToEarn).toBe(47);
    });

    it('forecast excludes delivery and promo discount, matching the server payment formula', () => {
        const totals = calculateCheckoutTotals({
            ...base,
            subtotal: 33.6,
            earnItems: [{ price: 33.6, quantity: 1 }],
            appliedPromo: 'X',
            appliedPromoDiscountPct: 5.65,
            freeShipping: false,
            deliveryMethod: 'unisend',
            bonusApplicable: true,
            bonusApplied: true,
            bonusBalance: 500,
            maxBonusSpendPercent: 100,
        });
        expect(totals.adjustedBonusToEarn).toBe(Math.floor((Math.round((totals.finalGrandTotal - totals.deliveryFee) * 100)) * 0.5 / 100));
    });

    describe('VAT, as the server stores it', () => {
        const gift = {
            subtotal: 31.5,
            earnItems: [{ price: 9, quantity: 3 }, { price: 4.5, quantity: 1 }],
            campaignDiscount: 9,
            campaignLineDiscounts: [{ index: 0, campaignId: 'gift', discount: 9 }],
            campaignGiftRules: [{ index: 0, rules: [{ campaignId: 'gift' }] }],
        };

        it('includes the delivery and subtracts the spent points', () => {
            const totals = calculateCheckoutTotals({
                ...base,
                subtotal: 50,
                earnItems: [{ price: 50, quantity: 1 }],
                freeShipping: false,
                deliveryMethod: 'courier_latvia',
                bonusApplicable: true,
                bonusApplied: true,
                bonusBalance: 500,
            });
            // Goods 8.68 + delivery 1.74 - 5.00 of points 0.87.
            expect(totals).toMatchObject({ deliveryFee: 10, bonusDiscount: 5, finalGrandTotal: 55, taxAmount: 9.55 });
        });

        it('keeps the free unit of a gift inside its line', () => {
            // 18.00 paid of the 3 x 9.00 line: 3.12; 4.50: 0.78.
            expect(calculateCheckoutTotals({ ...base, ...gift }).taxAmount).toBe(3.9);
        });

        it('books a winning promo code as one discount line, the gift then not applying', () => {
            // The server takes the promo code on a tie: 27.00 4.69 + 4.50 0.78 - 9.00 1.56.
            const totals = calculateCheckoutTotals({ ...base, ...gift, appliedPromo: 'SALE', appliedPromoDiscountPct: 9 });
            expect(totals).toMatchObject({ discount: 9, taxAmount: 3.91 });
        });
    });
});
