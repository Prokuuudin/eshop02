import { cache } from 'react'
import type { Product } from '@/data/products'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { STOREFRONT_PRODUCT_SELECT, type StorefrontProductRow } from '@/lib/product-overrides-mapping'
import { STOREFRONT_CARD_SELECT, STOREFRONT_WHERE, type StorefrontCardRow } from '@/lib/product-storefront-rows'
import {
    VARIANT_GROUPS_KEY,
    asSpecs,
    getLinkedChildIds,
    getVariantGroups,
    getVariantParentId,
    isValidVariantLink,
} from '@/lib/product-variants'

export type VariantLinkRow = { id: string; technicalSpecs: unknown; isActive?: boolean; isDeleted?: boolean }

type VariantChildNormalizers = {
    full: (rows: StorefrontProductRow[]) => Promise<Product[]>
    card: (rows: StorefrontCardRow[]) => Promise<Product[]>
}

/** Linked children are sold and shown only through their parent. */
export const getVariantChildIds = cache(async (): Promise<string[]> => {
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Product" WHERE "isDeleted" = false AND jsonb_exists("technicalSpecs", '__variantParentId')`
    return rows.map((row) => row.id)
})

/** Live variant parents for projections that do not read technicalSpecs. */
export const getVariantParentRows = cache(async (): Promise<VariantLinkRow[]> => {
    return prisma.$queryRaw<VariantLinkRow[]>`
        SELECT id, "technicalSpecs" FROM "Product"
        WHERE "isDeleted" = false AND "isActive" = true
          AND "technicalSpecs"->>'__variantGroupsJson' LIKE '%"productId"%'`
})

export async function getStorefrontListWhere(): Promise<Prisma.ProductWhereInput> {
    const childIds = await getVariantChildIds()
    return childIds.length ? { ...STOREFRONT_WHERE, NOT: { id: { in: childIds } } } : STOREFRONT_WHERE
}

/**
 * Summarize variant parents from sellable children. Links always come from DB rows; callers
 * provide the regular storefront normalizers so child pricing and campaigns stay identical.
 */
export async function attachVariantSummary(
    products: Product[],
    rows: readonly VariantLinkRow[],
    options: { withOffers: boolean },
    normalizers: VariantChildNormalizers,
): Promise<Product[]> {
    const parents = new Map<string, { link: VariantLinkRow & { isActive: boolean; isDeleted: boolean }; childIds: string[] }>()
    for (const row of rows) {
        const childIds = getLinkedChildIds(getVariantGroups({ technicalSpecs: asSpecs(row.technicalSpecs) }))
        if (!childIds.length || parents.has(row.id)) continue
        parents.set(row.id, {
            link: { id: row.id, technicalSpecs: row.technicalSpecs, isActive: row.isActive ?? true, isDeleted: row.isDeleted ?? false },
            childIds,
        })
    }
    if (!parents.size) return products

    const childIds = [...new Set([...parents.values()].flatMap((parent) => parent.childIds))]
    const where = { id: { in: childIds }, ...STOREFRONT_WHERE }
    const childRows: VariantLinkRow[] = []
    const normalizedChildren = options.withOffers
        ? await prisma.product.findMany({ where, select: STOREFRONT_PRODUCT_SELECT }).then((found) => {
            childRows.push(...found)
            return normalizers.full(found)
        })
        : await prisma.product.findMany({ where, select: STOREFRONT_CARD_SELECT }).then((found) => {
            childRows.push(...found)
            return normalizers.card(found)
        })
    const childRowById = new Map(childRows.map((row) => [row.id, row]))
    const childById = new Map(normalizedChildren.map((child) => [child.id, child]))

    return products.map((product) => {
        const parent = parents.get(product.id)
        if (!parent) return product
        const offers = parent.childIds.flatMap((id) => {
            const row = childRowById.get(id)
            const child = childById.get(id)
            return row && child && isValidVariantLink(parent.link, row) ? [child] : []
        })
        return summarizeVariantParent(product, offers, options.withOffers, asSpecs(parent.link.technicalSpecs)?.[VARIANT_GROUPS_KEY])
    })
}

function summarizeVariantParent(parent: Product, offers: Product[], withOffers: boolean, dbGroupsJson: string | undefined): Product {
    const {
        sku: _sku, barcode: _barcode, oldPrice: _oldPrice, bulkPricingTiers: _tiers, priceUnavailable: _unavailable,
        campaignOffers: _campaignOffers, secondItemOffers: _secondItemOffers, giftOffers: _giftOffers, variantOffers: _offers, ...rest
    } = parent
    const sellable = offers.filter((offer) => !offer.priceUnavailable)
    const inStock = sellable.filter((offer) => offer.stock > 0)
    const cheapest = (inStock.length ? inStock : sellable)
        .reduce<Product | undefined>((min, offer) => (!min || offer.price < min.price ? offer : min), undefined)
    // A gift campaign may cover only some of the variants, and other variants may count towards it.
    const giftOffers = [...new Map(sellable.flatMap((offer) => offer.giftOffers ?? []).map((gift) => [gift.id, gift])).values()]
    const summary: Product = cheapest
        ? {
            ...rest,
            price: cheapest.price,
            stock: sellable.reduce((sum, offer) => sum + offer.stock, 0),
            ...(cheapest.campaignOffers ? { campaignOffers: cheapest.campaignOffers } : {}),
            ...(cheapest.secondItemOffers ? { secondItemOffers: cheapest.secondItemOffers } : {}),
            ...(giftOffers.length ? { giftOffers } : {}),
        }
        : { ...rest, priceUnavailable: true, stock: 0 }
    if (dbGroupsJson) summary.technicalSpecs = { ...summary.technicalSpecs, [VARIANT_GROUPS_KEY]: dbGroupsJson }
    return withOffers ? { ...summary, variantOffers: offers } : summary
}

export type VariantChildRoute = { kind: 'product' } | { kind: 'shade'; parentId: string } | { kind: 'not_found' }

export const getVariantChildRoute = cache(async (productId: string): Promise<VariantChildRoute> => {
    const child = await prisma.product.findUnique({ where: { id: productId }, select: { id: true, technicalSpecs: true } })
    const parentId = child ? getVariantParentId({ technicalSpecs: asSpecs(child.technicalSpecs) }) : undefined
    if (!child || !parentId) return { kind: 'product' }
    const parent = await prisma.product.findUnique({
        where: { id: parentId },
        select: { id: true, isActive: true, isDeleted: true, technicalSpecs: true },
    })
    return parent && isValidVariantLink(parent, child) ? { kind: 'shade', parentId } : { kind: 'not_found' }
})
