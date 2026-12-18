import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Product } from '@/data/products'

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { product: { findMany } } }))

import { attachVariantSummary } from '@/lib/product-variant-storefront'

const gift = (id: string) => ({ id, name: id, buyQuantity: 2, getQuantity: 1, giftMechanic: 'cheapest' })
const groups = JSON.stringify([{ id: 'shade', name: 'Shade', options: ['a', 'b', 'c'].map((id) => ({ id, label: id, productId: id })) }])
const parentRow = { id: 'parent', technicalSpecs: { __variantGroupsJson: groups } }
const childRow = (id: string) => ({ id, technicalSpecs: { __variantParentId: 'parent' }, isActive: true, isDeleted: false })
const child = (id: string, extra: object) => ({ id, title: id, price: 10, stock: 5, ...extra }) as unknown as Product

const summarize = async (children: Product[]): Promise<Product> => {
  findMany.mockResolvedValue(children.map(({ id }) => childRow(id)))
  const normalize = async () => children
  // The parent itself is not sold, so an offer of its own must not reach the card.
  const parent = { id: 'parent', title: 'Parent', price: 1, stock: 0, giftOffers: [gift('own')] } as unknown as Product
  return (await attachVariantSummary([parent], [parentRow], { withOffers: false }, { full: normalize, card: normalize }))[0]
}

beforeEach(() => vi.clearAllMocks())

describe('gift offers on the card of a product with linked variants', () => {
  it('shows every campaign of the sellable variants once, also those the cheapest variant lacks', async () => {
    const summary = await summarize([
      child('a', { price: 8 }),
      child('b', { price: 10, giftOffers: [gift('x')] }),
      child('c', { price: 12, giftOffers: [gift('x'), gift('y')] }),
    ])
    expect(summary.price).toBe(8)
    expect(summary.giftOffers?.map(({ id }) => id)).toEqual(['x', 'y'])
  })

  it('names no campaign when no sellable variant takes part', async () => {
    const summary = await summarize([child('a', {}), child('b', { priceUnavailable: true, giftOffers: [gift('x')] })])
    expect(summary).not.toHaveProperty('giftOffers')
  })
})
