import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Product } from '@/data/products'

vi.mock('@/lib/use-translation', () => ({ useTranslation: () => ({ language: 'ru' }) }))
import ProductCampaignOffers from '@/components/ProductCampaignOffers'

describe('campaign offer display', () => {
  it('shows the percentage and order threshold where the discount applies', () => {
    const product = { campaignOffers: [{ id: 'beauty', discountPercent: 20, minOrderAmount: 100 }] } as Product
    const html = renderToStaticMarkup(React.createElement(ProductCampaignOffers, { product }))
    expect(html).toContain('−20%')
    expect(html).not.toContain('в корзине')
    expect(html).toContain('при заказе от')
    expect(html).toContain('100')
  })
  it('shows a second-item badge without any price', () => {
    const product = { price: 12.5, secondItemOffers: [{ id: 'kemon-2nd', name: 'Kemon', discountPercent: 50, minOrderAmount: 0 }] } as Product
    const html = renderToStaticMarkup(React.createElement(ProductCampaignOffers, { product }))
    expect(html).toContain('2-й товар −50%')
    expect(html).toContain('Kemon')
    expect(html).not.toContain('12')
  })
  it('shows overlapping campaigns with the same terms only once', () => {
    const product = {
      campaignOffers: [
        { id: 'all-products', name: '25%', discountPercent: 25, minOrderAmount: 0 },
        { id: 'sleek-line', name: '25% sleek line', discountPercent: 25, minOrderAmount: 0 },
      ],
    } as Product
    const html = renderToStaticMarkup(React.createElement(ProductCampaignOffers, { product }))
    expect(html.match(/−25%/g)).toHaveLength(1)
    expect(html).toContain('25% sleek line')
    expect(html).not.toContain('>25%</span>')
  })
  it('does not repeat the discount size next to the badge when the campaign name is only that size', () => {
    const product = {
      campaignOffers: [
        { id: 'forty', name: '40%', discountPercent: 40, minOrderAmount: 0 },
        { id: 'quarter', name: '25', discountPercent: 25, minOrderAmount: 0 },
        { id: 'ten', name: ' −10 % ', discountPercent: 10, minOrderAmount: 0 },
      ],
      secondItemOffers: [{ id: 'half', name: '50%', discountPercent: 50, minOrderAmount: 0 }],
    } as Product
    const html = renderToStaticMarkup(React.createElement(ProductCampaignOffers, { product }))
    expect(html).toContain('−40%')
    expect(html).toContain('−25%')
    expect(html).toContain('−10%')
    expect(html).toContain('2-й товар −50%')
    expect(html).not.toContain('<span')
  })
  it('keeps a numeric campaign name that differs from the badge', () => {
    const product = { campaignOffers: [{ id: 'odd', name: '30%', discountPercent: 25, minOrderAmount: 0 }] } as Product
    const html = renderToStaticMarkup(React.createElement(ProductCampaignOffers, { product }))
    expect(html).toContain('>30%</span>')
  })
  it('keeps offers with different order thresholds visible', () => {
    const product = {
      campaignOffers: [
        { id: 'direct', discountPercent: 25, minOrderAmount: 0 },
        { id: 'bulk', discountPercent: 25, minOrderAmount: 100 },
      ],
    } as Product
    const html = renderToStaticMarkup(React.createElement(ProductCampaignOffers, { product }))
    expect(html.match(/−25%/g)).toHaveLength(2)
    expect(html).toContain('100')
  })
  it('shows the gift badge, its name and how many units are needed', () => {
    const product = { price: 12.5, giftOffers: [
      { id: 'g', name: 'Лето', giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, minOrderAmount: 50 },
      { id: 'same', name: '5+2', giftMechanic: 'same_product', buyQuantity: 5, getQuantity: 2, minOrderAmount: 0 },
    ] } as Product
    const html = renderToStaticMarkup(React.createElement(ProductCampaignOffers, { product }))
    expect(html).toContain('2+1')
    expect(html).toContain('>Лето</span>')
    expect(html).toContain('При покупке 3 шт. товаров акции 1 шт. с самой низкой ценой — бесплатно')
    expect(html).toContain('При покупке 7 шт. этого товара 2 шт. — бесплатно')
    expect(html).toContain('при заказе от')
    expect(html).not.toContain('>5+2</span>')
    expect(html).not.toContain('12,5')
  })
  it('omits the offer when no campaigns match or prices were redacted', () => {
    expect(renderToStaticMarkup(React.createElement(ProductCampaignOffers, { product: {} as Product }))).toBe('')
  })
})
