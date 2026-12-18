import type { BuyXGetYRule } from '@/lib/buy-x-get-y'
import type { CampaignResult, GiftHint } from '@/lib/promo-campaigns'
import type { ServerOrderItem } from '@/lib/orders-data-types'

/** Wording of "buy X, get Y free" shared by the catalogue, the cart, orders and the invoice. */
type Lang = 'ru' | 'en' | 'lv'
type Terms = Pick<BuyXGetYRule, 'giftMechanic' | 'buyQuantity' | 'getQuantity'>
export type GiftUnits = { units: number; discount: number }

export function giftBadge({ buyQuantity, getQuantity }: Pick<Terms, 'buyQuantity' | 'getQuantity'>): string {
  return `${buyQuantity}+${getQuantity}`
}

export function giftTerms(offer: Terms, lang: Lang): string {
  const all = offer.buyQuantity + offer.getQuantity
  const free = offer.getQuantity
  if (offer.giftMechanic === 'same_product') {
    return {
      ru: `При покупке ${all} шт. этого товара ${free} шт. — бесплатно`,
      en: `Buy ${all} pcs of this product, get ${free} of them free`,
      lv: `Pērkot ${all} gab. šīs preces, ${free} gab. — bez maksas`,
    }[lang]
  }
  return {
    ru: `При покупке ${all} шт. товаров акции ${free} шт. с самой низкой ценой — бесплатно`,
    en: `Buy ${all} items of this offer, get ${free} with the lowest price free`,
    lv: `Pērkot ${all} gab. akcijas preču, ${free} gab. ar zemāko cenu — bez maksas`,
  }[lang]
}

export function giftHintText(hint: GiftHint, lang: Lang): string {
  const same = hint.giftMechanic === 'same_product'
  const offer = `${giftBadge(hint)}${hint.name ? ` (${hint.name})` : ''}`
  const { missingUnits: missing, getQuantity: free } = hint
  return {
    ru: `Акция ${offer}: добавьте ещё ${missing} шт. ${same ? 'этого товара' : 'товаров акции'} — ${free} шт. будет бесплатно`,
    en: `Offer ${offer}: add ${missing} more ${same ? 'of this product' : 'items of this offer'} to get ${free} free`,
    lv: `Akcija ${offer}: pievienojiet vēl ${missing} gab. ${same ? 'šīs preces' : 'akcijas preču'} — ${free} gab. būs bez maksas`,
  }[lang]
}

export function giftUnitsText(units: number, lang: Lang): string {
  return { ru: `${units} шт. бесплатно`, en: `${units} ${units === 1 ? 'pc' : 'pcs'} free`, lv: `${units} gab. bez maksas` }[lang]
}

/** Note under an invoice line, which itself keeps the normal price. `amount` is formatted by the invoice. */
export function giftInvoiceText({ units }: GiftUnits, amount: string, lang: 'lv' | 'en'): string {
  return lang === 'lv'
    ? `t. sk. dāvanā: ${units} gab., atlaide 100%: −${amount}`
    : `incl. gift: ${units} ${units === 1 ? 'pc' : 'pcs'}, 100% discount: −${amount}`
}

/** Free units of an order line; null for a paid line and for second-item discounts. */
export function giftUnitsOf(item: Pick<ServerOrderItem, 'promotionRules' | 'promotionDiscountedUnits' | 'promotionDiscount'>): GiftUnits | null {
  return item.promotionRules?.length && item.promotionDiscountedUnits
    ? { units: item.promotionDiscountedUnits, discount: item.promotionDiscount ?? 0 } : null
}

/** Free units of a cart line, `index` being its place among the evaluated items. */
export function giftLine(offer: Pick<CampaignResult, 'lineDiscounts' | 'giftRules'>, index: number): GiftUnits | null {
  const line = offer.giftRules && offer.lineDiscounts?.find((discount) => discount.index === index)
  return line ? { units: line.discountedUnits, discount: line.discount } : null
}
