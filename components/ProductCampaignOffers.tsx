'use client';

import React from 'react';
import type { Product } from '@/data/products';
import { useTranslation } from '@/lib/use-translation';
import { formatEuro, getLocaleFromLanguage } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { giftBadge, giftTerms } from '@/lib/gift-offer-text';

type CampaignOffer = NonNullable<Product['campaignOffers']>[number];

function visibleOffers(offers: CampaignOffer[]): CampaignOffer[] {
  const unique = new Map<string, CampaignOffer>();

  for (const offer of offers) {
    const key = `${offer.discountPercent}:${offer.minOrderAmount}`;
    const current = unique.get(key);
    if (!current || (offer.name?.trim().length ?? 0) > (current.name?.trim().length ?? 0)) {
      unique.set(key, offer);
    }
  }

  return [...unique.values()];
}

// A campaign named only by its size ("40%", "25", "−10 %") would repeat the badge, so it gets no label.
function offerLabel(offer: { name?: string; discountPercent: number }): string | undefined {
  const name = offer.name?.trim();
  if (!name) return undefined;
  const sizeOnly = /^[-−–]?\s*(\d+(?:[.,]\d+)?)\s*%?$/.exec(name);
  return sizeOnly && Number(sizeOnly[1].replace(',', '.')) === offer.discountPercent ? undefined : name;
}

export default function ProductCampaignOffers({ product }: { product: Product }): React.ReactElement | null {
  const { language } = useTranslation();
  const offers = visibleOffers(product.campaignOffers ?? []);
  const secondItemOffers = product.secondItemOffers ?? [];
  const giftOffers = product.giftOffers ?? [];
  if (!offers.length && !secondItemOffers.length && !giftOffers.length) return null;
  const text = {
    ru: { minimum: 'при заказе от', secondItem: '2-й товар' },
    en: { minimum: 'on orders from', secondItem: '2nd item' },
    lv: { minimum: 'pasūtījumiem no', secondItem: '2. prece' },
  }[language];
  return (
    <div className="product-campaign-offers mt-2 space-y-1 text-xs text-red-700 dark:text-red-400">
      {offers.map((offer) => (
        <div key={offer.id}>
          <Badge className="bg-red-600 text-white">−{offer.discountPercent}%</Badge>
          {offerLabel(offer) && <span className="ml-1">{offerLabel(offer)}</span>}
          {offer.minOrderAmount > 0 && ` ${text.minimum} ${formatEuro(offer.minOrderAmount, getLocaleFromLanguage(language))}`}
        </div>
      ))}
      {secondItemOffers.map((offer) => (
        <div key={offer.id} className="product-campaign-offers__second-item">
          <Badge className="bg-red-600 text-white">{text.secondItem} −{offer.discountPercent}%</Badge>
          {offerLabel(offer) && <span className="ml-1">{offerLabel(offer)}</span>}
          {offer.minOrderAmount > 0 && ` ${text.minimum} ${formatEuro(offer.minOrderAmount, getLocaleFromLanguage(language))}`}
        </div>
      ))}
      {giftOffers.map((offer) => (
        <div key={offer.id} className="product-campaign-offers__gift">
          <Badge className="bg-red-600 text-white">{giftBadge(offer)}</Badge>
          {offer.name?.trim() && offer.name.trim() !== giftBadge(offer) && <span className="ml-1">{offer.name.trim()}</span>}
          {offer.minOrderAmount > 0 && ` ${text.minimum} ${formatEuro(offer.minOrderAmount, getLocaleFromLanguage(language))}`}
          <p>{giftTerms(offer, language)}</p>
        </div>
      ))}
    </div>
  );
}
