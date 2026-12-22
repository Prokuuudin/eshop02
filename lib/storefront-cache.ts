import 'server-only'

import { unstable_cache } from 'next/cache'
import { prisma } from '@/lib/prisma'
import { getCategoriesConfigFromStore } from '@/lib/categories-server-store'
import { filterEmptySubcategories } from '@/lib/filter-empty-subcategories'
import { getBrandsConfigFromStore } from '@/lib/brands-server-store'
import { brandSlug } from '@/lib/brand-slug'
import { readBannersData, type Banner } from '@/lib/banners-server-store'
import { isBannerLive } from '@/lib/banner-schedule'
import { sanitizeStoredLink } from '@/lib/safe-link'
import { attachVariantSummary, getProductOverrides, getVariantChildIds, mapDbToProduct, mergeProductsWithOverrides } from '@/lib/product-overrides-store'
import { mapStorefrontCardRow, STOREFRONT_CARD_SELECT } from '@/lib/product-storefront-rows'
import { getProductSubcategory } from '@/lib/product-overrides-mapping'
import type { Product } from '@/data/products'
import { getLocaleConfig } from '@/lib/locale-config-server-store'
import { getBonusProgramConfig } from '@/lib/bonus-config-server-store'
import { attachCampaignOffersFromDb, isCampaignActive, readPromoCampaigns, type PromoCampaign } from '@/lib/promo-campaigns'
import { getValidOldPrice } from '@/lib/product-campaign-price'
import { toStorefrontProducts } from '@/lib/product-sellability'

export const STOREFRONT_CACHE_TAGS = {
  categories: 'storefront-categories',
  brands: 'storefront-brands',
  banners: 'storefront-banners',
  bestsellers: 'storefront-bestsellers',
  saleProducts: 'storefront-sale-products',
  locale: 'storefront-locale',
  bonus: 'storefront-bonus',
} as const

export const getCachedCategories = unstable_cache(async () => {
  const [config, products] = await Promise.all([
    getCategoriesConfigFromStore(),
    prisma.product.findMany({
      where: { isDeleted: false, isActive: true },
      select: { id: true, category: true },
    }).then((rows) => rows.map((row) => ({
      category: row.category,
      subcategory: getProductSubcategory(row.id),
    }))),
  ])
  return filterEmptySubcategories(config.categories, products)
}, ['storefront-categories-v1'], { revalidate: 600, tags: [STOREFRONT_CACHE_TAGS.categories] })

export const getCachedBrands = unstable_cache(async () => {
  const [config, activeProducts] = await Promise.all([
    getBrandsConfigFromStore(),
    prisma.product.findMany({
      where: { isDeleted: false, isActive: true },
      select: { brand: true },
      distinct: ['brand'],
    }),
  ])
  const activeBrandIds = new Set(activeProducts.map((product) => brandSlug(product.brand)))
  return config.brands.filter((brand) => brand.isDistributor || activeBrandIds.has(brand.id))
}, ['storefront-brands-v1'], { revalidate: 600, tags: [STOREFRONT_CACHE_TAGS.brands] })

/** Switched-on banners with their display periods; whether a period has started is decided per call below. */
const loadSwitchedOnBanners = unstable_cache(async (): Promise<Banner[]> => {
  const data = await readBannersData()
  return data.banners
    .filter((banner) => banner.active && (banner.type === 'sale' || banner.type === 'image' || banner.type === 'video'))
    .sort((a, b) => a.order - b.order)
    .map((banner) => ({ ...banner, link: sanitizeStoredLink(banner.link) }))
}, ['storefront-sale-banners-v2'], { revalidate: 600, tags: [STOREFRONT_CACHE_TAGS.banners] })

/**
 * Banners on display now, in their stored order. The period check runs after the data cache on every
 * call, so a scheduled banner appears and an expired one disappears at the next render without a cron
 * job or cache invalidation. Statically rendered pages (layout footer promo) refresh within the
 * cache's 600 s revalidation, which unstable_cache also applies to the page.
 */
export async function getCachedSaleBanners(now: Date = new Date()): Promise<Banner[]> {
  return (await loadSwitchedOnBanners()).filter((banner) => isBannerLive(banner, now))
}

/**
 * Campaigns active right now. Resolved on every request, outside the data cache, and
 * passed to the cached loaders as an argument (arguments are part of the cache key):
 * a campaign starting or ending by date switches to a fresh entry instead of waiting
 * for time-based revalidation of an entry computed with the previous campaign set.
 */
async function readActiveCampaigns(now = new Date()): Promise<PromoCampaign[]> {
  return (await readPromoCampaigns(prisma)).filter((campaign) => isCampaignActive(campaign, now))
}

const loadBestsellers = unstable_cache(async (campaigns: PromoCampaign[]): Promise<Product[]> => {
  const rows = await prisma.$queryRaw<{ product_id: string }[]>`
    SELECT item->>'id' AS product_id
    FROM "Order", jsonb_array_elements(items::jsonb) AS item
    WHERE item->>'id' IS NOT NULL
    GROUP BY item->>'id'
    ORDER BY SUM((item->>'quantity')::int) DESC
    LIMIT 24
  `
  const ids = rows.map((row) => row.product_id)
  if (!ids.length) return []
  // Linked variant children sell through their parent and are never listed on their own.
  const childIds = await getVariantChildIds()
  const products = await prisma.product.findMany({
    where: { id: { in: ids }, isActive: true, image: { not: null }, ...(childIds.length ? { NOT: { id: { in: childIds } } } : {}) },
  })
  const byId = new Map(products.map((product) => [product.id, product]))
  const picked = ids.flatMap((id) => {
    const product = byId.get(id)
    return product ? [product] : []
  }).slice(0, 16)
  const withOffers = await attachCampaignOffersFromDb(prisma, picked.map(mapDbToProduct), campaigns)
  return toStorefrontProducts(await attachVariantSummary(withOffers, picked, { withOffers: false }))
}, ['storefront-bestsellers-v4'], { revalidate: 600, tags: [STOREFRONT_CACHE_TAGS.bestsellers] })

export async function getCachedBestsellers(): Promise<Product[]> {
  return loadBestsellers(await readActiveCampaigns())
}

const loadSaleProducts = unstable_cache(async (campaigns: PromoCampaign[]): Promise<Product[]> => {
  // Apply the same overrides as the catalog before checking discounts and stock.
  // SQL price/stock/campaign filters would miss products changed by an override.
  const childIds = await getVariantChildIds()
  const [rows, overrides] = await Promise.all([
    prisma.product.findMany({
      where: { isActive: true, isDeleted: false, ...(childIds.length ? { NOT: { id: { in: childIds } } } : {}) },
      orderBy: { id: 'asc' },
      select: STOREFRONT_CARD_SELECT,
    }),
    getProductOverrides(),
  ])
  const products = mergeProductsWithOverrides(rows.map(mapStorefrontCardRow), overrides)
  const withOffers = await attachCampaignOffersFromDb(prisma, products, campaigns)
  return toStorefrontProducts(await attachVariantSummary(withOffers, rows, { withOffers: false }, overrides))
    .filter((product) => !product.priceUnavailable && product.stock > 0 && (
      product.campaignOffers?.length || product.badges?.includes('sale')
      || getValidOldPrice(product.price, product.oldPrice) !== undefined
    ))
    .sort((a, b) => {
      const discount = (product: Product) => product.campaignOffers?.[0]?.discountPercent ?? 0
      return discount(b) - discount(a)
    })
}, ['storefront-sale-products-v7'], { revalidate: 300, tags: [STOREFRONT_CACHE_TAGS.saleProducts] })

export async function getCachedSaleProducts(): Promise<Product[]> {
  return loadSaleProducts(await readActiveCampaigns())
}

export const getCachedLocaleConfig = unstable_cache(getLocaleConfig, ['storefront-locale-v1'], {
  revalidate: 600,
  tags: [STOREFRONT_CACHE_TAGS.locale],
})

export const getCachedBonusConfig = unstable_cache(getBonusProgramConfig, ['storefront-bonus-v1'], {
  revalidate: 600,
  tags: [STOREFRONT_CACHE_TAGS.bonus],
})
