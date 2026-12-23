import type { DeliveryMethod } from '@/lib/orders-store';
import { calcEarnedPointsForPayment, eurosToPoints, pointsToEuros, type BonusLineItem, type PaymentEarnConfig } from '@/lib/bonus-program';
import { calcDeliveryFee } from '@/lib/delivery';
import { calculateVatForModel, inLineDiscounts, type GiftSplit, type NewOrderVatModel } from '@/lib/tax';

type CheckoutTotalsInput = {
    subtotal: number;
    vatModel: NewOrderVatModel;
    appliedPromo: string | undefined;
    appliedPromoDiscountPct: number | null;
    campaignDiscount: number;
    /** Per-line split of the campaigns, to keep gifts and second items inside their lines. */
    campaignLineDiscounts?: GiftSplit['lineDiscounts'];
    campaignGiftRules?: GiftSplit['giftRules'];
    campaignLineTerms?: GiftSplit['lineTerms'];
    freeShipping: boolean;
    country?: import('@/lib/delivery').DeliveryCountry;
    shippingSettings?: import('@/lib/commerce-settings').CommerceSettings;
    deliveryMethod: DeliveryMethod;
    bonusApplicable: boolean;
    bonusApplied: boolean;
    bonusBalance: number;
    maxBonusSpendPercent: number;
    /** Lines (also of the VAT) and program settings for the forecast; points are credited only after payment. */
    earnItems: BonusLineItem[];
    earnConfig: PaymentEarnConfig;
};

export function calculateCheckoutTotals(input: CheckoutTotalsInput): {
    discount: number;
    subtotalAfterDiscount: number;
    deliveryFee: number;
    taxAmount: number;
    grandTotal: number;
    maxBonusSpendPoints: number;
    maxBonusDiscount: number;
    bonusSpentPoints: number;
    bonusDiscount: number;
    finalGrandTotal: number;
    /** Forecast before points are spent. */
    bonusToEarn: number;
    /** Forecast for the amount actually paid, spent points included. */
    adjustedBonusToEarn: number;
} {
    const promoDiscount = input.appliedPromo && input.appliedPromoDiscountPct !== null
        ? input.appliedPromoDiscountPct
        : 0;
    const discount = Math.max(promoDiscount, input.campaignDiscount);
    const subtotalAfterDiscount = input.subtotal - discount;
    const deliveryFee = input.freeShipping
        ? 0
        : calcDeliveryFee(input.deliveryMethod, subtotalAfterDiscount, input.country, input.shippingSettings);
    const grandTotal = subtotalAfterDiscount + deliveryFee;
    const maxBonusSpendPoints = input.bonusApplicable
        ? Math.min(input.bonusBalance, eurosToPoints((grandTotal * input.maxBonusSpendPercent) / 100))
        : 0;
    const maxBonusDiscount = pointsToEuros(maxBonusSpendPoints);
    const bonusSpentPoints = input.bonusApplied ? maxBonusSpendPoints : 0;
    const bonusDiscount = pointsToEuros(bonusSpentPoints);
    const finalGrandTotal = grandTotal - bonusDiscount;
    // Catalog prices include VAT: taxAmount is informational, the VAT the server stores with the order
    // (lib/server-pricing.ts). The server takes the promo code when it is at least the campaign discount.
    const usePromo = promoDiscount > 0 && promoDiscount >= input.campaignDiscount;
    const inLine = usePromo ? [] : inLineDiscounts(input.earnItems.length, {
        lineDiscounts: input.campaignLineDiscounts, giftRules: input.campaignGiftRules, lineTerms: input.campaignLineTerms,
    });
    const taxAmount = calculateVatForModel(input.vatModel, {
        subtotal: input.subtotal,
        lines: input.earnItems.map((item, index) => ({ price: item.price, quantity: item.quantity, ...inLine[index] })),
        discount,
        delivery: deliveryFee,
        bonusSpent: bonusSpentPoints,
    });
    // Same formula the server uses when the payment is confirmed: goods actually paid
    // after promo/campaign discount and spent bonuses, delivery excluded, floored.
    const forecast = (total: number): number => calcEarnedPointsForPayment({
        items: input.earnItems,
        goodsSubtotal: input.subtotal,
        total,
        delivery: deliveryFee,
        config: input.earnConfig,
    });
    const bonusToEarn = forecast(grandTotal);
    const adjustedBonusToEarn = forecast(finalGrandTotal);

    return {
        discount,
        subtotalAfterDiscount,
        deliveryFee,
        taxAmount,
        grandTotal,
        maxBonusSpendPoints,
        maxBonusDiscount,
        bonusSpentPoints,
        bonusDiscount,
        finalGrandTotal,
        bonusToEarn,
        adjustedBonusToEarn,
    };
}
