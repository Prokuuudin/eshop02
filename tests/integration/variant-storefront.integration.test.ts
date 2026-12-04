import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import type { Product } from '@/data/products'

// Storefront visibility of linked variant children and the parent's offer summary, on real rows in an
// in-memory PostgreSQL. All fixtures are synthetic.
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ unstable_cache: <T,>(fn: T) => fn, revalidateTag: () => undefined, revalidatePath: () => undefined }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
const auth = vi.hoisted(() => ({ user: null as null | { id: string } }))
vi.mock('@/lib/server-auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/server-auth')>(),
  getServerUser: async () => auth.user,
}))

let pg: PGlite
let socket: PGLiteSocketServer
let db: typeof import('@/lib/prisma').prisma
let store: typeof import('@/lib/product-overrides-store')
let storefrontCache: typeof import('@/lib/storefront-cache')
let searchIndex: typeof import('@/lib/product-search-index')
let catalogService: typeof import('@/lib/catalog-service')
let productsRoute: typeof import('@/app/api/products/route').GET
let initialCatalog: typeof import('@/lib/initial-catalog-products')

const CHILD_IDS = ['vs-child-1', 'vs-child-2', 'vs-child-3', 'vs-child-5', 'vs-child-4', 'vs-child-6', 'vs-child-7', 'vs-child-off', 'vs-child-arch', 'vs-child-stale']
const freePort = (): Promise<number> => new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => { const p = (probe.address() as { port: number }).port; probe.close(() => resolve(p)) })
})
const get = (url: string) => new NextRequest(`http://localhost${url}`, { headers: { 'x-forwarded-for': '203.0.113.40' } })
const groups = (...productIds: string[]) => JSON.stringify([{
  name: 'Shade', required: true, options: productIds.map((productId, index) => ({ value: `${index + 1}/0`, productId })),
}])
const ids = (products: Array<{ id: string }>) => products.map((product) => product.id)
const expectNoChildren = (list: string[], label: string): void => {
  for (const id of CHILD_IDS) expect(list, `${label} lists ${id}`).not.toContain(id)
}

async function everyListing(): Promise<Record<string, string[]>> {
  const plain = (await store.getMergedProductById('vs-plain'))!
  return {
    catalog: ids((await store.getDbProductsPaginated({ take: 200 })).products),
    catalogCards: ids((await store.getDbProductsPaginated({ take: 200, projection: 'card' })).products),
    catalogBrandFilter: ids((await store.getDbProductsPaginated({ take: 200, brandNames: ['Vartest'] })).products),
    facets: ids(await store.getStorefrontFacetProducts()),
    searchIndex: ids(await searchIndex.getProductSearchIndex(Date.now() + 10 * 60_000)),
    searchCatalog: ids(await catalogService.searchCatalog('Vartest shade')),
    sitemap: ids(await store.getPublicProductSitemapRows()),
    related: ids(await store.getRelatedStorefrontProducts(plain, 20)),
    relatedExplicit: ids(await store.getRelatedStorefrontProducts({ ...plain, relatedProductIds: [...CHILD_IDS, 'vs-parent'] }, 20)),
    boughtTogether: ids(await store.getBoughtTogetherStorefrontProducts(plain, [...CHILD_IDS, 'vs-parent'], 20)),
    byIds: ids(await store.getMergedProductsByIds([...CHILD_IDS, 'vs-parent'])),
    bestsellers: ids(await storefrontCache.getCachedBestsellers()),
    sale: ids(await storefrontCache.getCachedSaleProducts()),
  }
}

beforeAll(async () => {
  const port = await freePort()
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`
  process.env.DATABASE_URL = url
  const dir = mkdtempSync(path.join(tmpdir(), 'variant-storefront-'))
  const file = path.join(dir, 'schema.sql')
  execFileSync(process.execPath, [path.join('node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'diff', '--from-empty', '--to-schema', path.join('prisma', 'schema.prisma'), '--script', '--output', file], { stdio: 'ignore', env: { ...process.env, DATABASE_URL: url } })
  pg = new PGlite({ extensions: { pg_trgm } })
  await pg.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm;')
  await pg.exec(readFileSync(file, 'utf8'))
  rmSync(dir, { recursive: true, force: true })
  socket = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port, maxConnections: 20 })
  await socket.start()

  db = (await import('@/lib/prisma')).prisma
  store = await import('@/lib/product-overrides-store')
  storefrontCache = await import('@/lib/storefront-cache')
  searchIndex = await import('@/lib/product-search-index')
  catalogService = await import('@/lib/catalog-service')
  productsRoute = (await import('@/app/api/products/route')).GET
  initialCatalog = await import('@/lib/initial-catalog-products')

  const base = { brand: 'Vartest', category: 'hair', image: '/vs.png', stock: 10, isActive: true, isDeleted: false, badges: ['sale'], images: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [] }
  const child = (id: string, parentId: string, data: { price: number } & Record<string, unknown>) => db.product.create({
    data: { ...base, id, title: `Vartest shade ${id}`, technicalSpecs: { __variantParentId: parentId }, ...data },
  })
  await db.product.create({
    data: {
      ...base, id: 'vs-parent', title: 'Vartest shade color', price: 1, oldPrice: 2, stock: 0, sku: 'VS-PARENT', barcode: '4000000000001',
      bulkPricingTiers: [{ quantity: 10, pricePerUnit: 0.5 }], createdAt: new Date('2020-01-01T00:00:00Z'),
      technicalSpecs: { __variantGroupsJson: groups('vs-child-1', 'vs-child-2', 'vs-child-3', 'vs-child-5') },
    },
  })
  await child('vs-child-1', 'vs-parent', { price: 14.35, oldPrice: 15.5, stock: 5, sku: 'VS-C1' })
  await child('vs-child-2', 'vs-parent', { price: 12.15, stock: 7, sku: 'VS-C2' })
  // ERP product without an ERP price and without approval: not sellable, not part of the summary.
  await child('vs-child-3', 'vs-parent', { price: 9.05, stock: 50, externalId: 'VS-ERP-3', erpPriceMissing: true })
  // Cheaper but out of stock: an in-stock shade sets the price.
  await child('vs-child-5', 'vs-parent', { price: 10.5, stock: 0 })

  await db.product.create({
    data: { ...base, id: 'vs-parent-nostock', title: 'Vartest shade sold out', price: 2, stock: 3, technicalSpecs: { __variantGroupsJson: groups('vs-child-6', 'vs-child-7') } },
  })
  await child('vs-child-6', 'vs-parent-nostock', { price: 7.7, stock: 0 })
  await child('vs-child-7', 'vs-parent-nostock', { price: 6.6, stock: 0 })

  await db.product.create({
    data: { ...base, id: 'vs-parent-empty', title: 'Vartest shade empty', price: 3, stock: 4, technicalSpecs: { __variantGroupsJson: groups('vs-child-4') } },
  })
  await child('vs-child-4', 'vs-parent-empty', { price: 8.4, stock: 9, externalId: 'VS-ERP-4', erpPriceMissing: true })

  await db.product.create({
    data: { ...base, id: 'vs-parent-off', title: 'Vartest shade off', price: 3, isActive: false, technicalSpecs: { __variantGroupsJson: groups('vs-child-off') } },
  })
  await child('vs-child-off', 'vs-parent-off', { price: 6.1 })
  await db.product.create({
    data: { ...base, id: 'vs-parent-arch', title: 'Vartest shade archived', price: 3, isDeleted: true, technicalSpecs: { __variantGroupsJson: groups('vs-child-arch') } },
  })
  await child('vs-child-arch', 'vs-parent-arch', { price: 6.2 })
  // Marked for vs-parent, but vs-parent does not list it: a stale link.
  await child('vs-child-stale', 'vs-parent', { price: 6.3 })

  await db.product.create({
    data: {
      ...base, id: 'vs-legacy', title: 'Vartest shade legacy', price: 20, oldPrice: 25, sku: 'VS-LEGACY',
      technicalSpecs: { __variantGroupsJson: JSON.stringify([{ name: 'Size', required: true, options: [{ value: 'S' }, { value: 'L', priceAdjustment: 4.5 }] }]) },
    },
  })
  await db.product.create({ data: { ...base, id: 'vs-plain', title: 'Vartest shade plain', price: 1.25 } })

  await db.keyValueSetting.create({
    data: {
      key: 'promo-campaigns',
      value: [{
        id: 'vs-campaign', name: 'Synthetic', description: '', type: 'discount', discountPercent: 10, startDate: '2020-01-01', endDate: '', active: true,
        targetCategories: [], targetSubcategories: [], targetBrands: ['Vartest'], minOrderAmount: 0, createdAt: '2020-01-01', updatedAt: '2020-01-01',
      }],
    },
  })
  // Bestsellers come from orders; children and the parent are both in one so the list proves the filter.
  await db.order.create({
    data: {
      id: 'vs-order-1', createdAt: new Date(), items: [{ id: 'vs-child-1', quantity: 9 }, { id: 'vs-child-off', quantity: 8 }, { id: 'vs-parent', quantity: 2 }, { id: 'vs-plain', quantity: 1 }],
      subtotal: 0, tax: 0, delivery: 0, total: 0,
      deliveryMethod: 'pickup', paymentMethod: 'cash', firstName: 'A', lastName: 'B', email: 'vs@example.test', phone: '1', address: 'x', city: 'y',
    },
  })
}, 120_000)

afterAll(async () => { await db?.$disconnect(); await socket?.stop(); await pg?.close() })
beforeEach(async () => {
  await db.rateLimit.deleteMany({})
  await db.keyValueSetting.deleteMany({ where: { key: 'product-overrides' } })
})

describe('linked variant children on the storefront', () => {
  it('are absent from every listing, search and the sitemap, while the parent is present', async () => {
    const listings = await everyListing()
    for (const [label, list] of Object.entries(listings)) {
      expectNoChildren(list, label)
      expect(list, `${label} lacks the parent`).toContain('vs-parent')
    }
    // Products without technical specs (NULL) must not drop out with the child filter.
    expect(listings.searchCatalog).toContain('vs-plain')
    expect(listings.catalog).toContain('vs-legacy')
  })

  it('stay hidden when their parent is switched off or archived', async () => {
    const listings = await everyListing()
    for (const [label, list] of Object.entries(listings)) {
      expect(list, `${label} lists the switched-off parent's child`).not.toContain('vs-child-off')
      expect(list, `${label} lists the archived parent's child`).not.toContain('vs-child-arch')
    }
    expect(await store.getVariantChildIds()).toEqual(expect.arrayContaining(CHILD_IDS))
  })

  it('are still returned to the cart refresh by id', async () => {
    const body = await (await productsRoute(get('/api/products?ids=vs-child-1,vs-child-2'))).json() as { data: { products: Array<{ id: string }> } }
    expect(ids(body.data.products).sort()).toEqual(['vs-child-1', 'vs-child-2'])
  })
})

describe('the parent summary', () => {
  it('is the lowest in-stock price and the summed stock of sellable children, without own codes or old price', async () => {
    const parent = (await store.getMergedProductById('vs-parent'))!
    expect(parent.price).toBe(12.15)
    expect(parent.stock).toBe(12)
    expect(parent.priceUnavailable).toBeUndefined()
    expect(parent.oldPrice).toBeUndefined()
    expect(parent.sku).toBeUndefined()
    expect(parent.barcode).toBeUndefined()
    expect(parent.bulkPricingTiers).toBeUndefined()
    const cheapest = (await store.getDbProductsPaginated({ ids: ['vs-child-2'] })).products[0]
    expect(parent.campaignOffers).toEqual(cheapest.campaignOffers)
    expect(parent.campaignOffers?.[0]?.discountPercent).toBe(10)
  })

  it('is the same in lists and in the card projection', async () => {
    const full = (await store.getDbProductsPaginated({ take: 200 })).products.find((product) => product.id === 'vs-parent')!
    const card = (await store.getMergedProductsByIds(['vs-parent']))[0]
    for (const product of [full, card]) {
      expect(product.price).toBe(12.15)
      expect(product.stock).toBe(12)
      expect(product.variantOffers).toBeUndefined()
    }
  })

  it('falls back to the lowest price with no stock when no sellable shade is in stock', async () => {
    const parent = (await store.getMergedProductById('vs-parent-nostock'))!
    expect(parent.price).toBe(6.6)
    expect(parent.stock).toBe(0)
    expect(parent.priceUnavailable).toBeUndefined()
  })

  it('is what the catalog index sorts, filters and counts by', async () => {
    const facet = (await store.getStorefrontFacetProducts()).find((product) => product.id === 'vs-parent')!
    expect(facet).toMatchObject({ price: 12.15, stock: 12 })
    expect(facet.priceUnavailable).toBeUndefined()
    expect(facet.sku).toBeUndefined()
    expect(facet.barcode).toBeUndefined()
    auth.user = { id: 'vs-client' }
    try {
      const cheap = await initialCatalog.getInitialCatalogProducts({ language: 'ru', brands: ['vartest'], maxPrice: 10 })
      expect(ids(cheap.products)).not.toContain('vs-parent')
      const ranged = await initialCatalog.getInitialCatalogProducts({ language: 'ru', brands: ['vartest'], minPrice: 12, maxPrice: 13 })
      expect(ids(ranged.products)).toContain('vs-parent')
      // Available first: the oldest product, in stock only through its shades, precedes unavailable ones.
      const all = ids((await initialCatalog.getInitialCatalogProducts({ language: 'ru', brands: ['vartest'] })).products)
      expect(all.indexOf('vs-parent')).toBeGreaterThanOrEqual(0)
      expect(all.indexOf('vs-parent')).toBeLessThan(all.indexOf('vs-parent-empty'))
    } finally {
      auth.user = null
    }
  })

  it('marks a parent without sellable children as unavailable with no stock', async () => {
    const parent = (await store.getMergedProductById('vs-parent-empty'))!
    expect(parent.priceUnavailable).toBe(true)
    expect(parent.stock).toBe(0)
    expect(parent).not.toHaveProperty('price')
    expect(parent.variantOffers?.map((offer) => offer.id)).toEqual(['vs-child-4'])
  })

  it('carries the children as offers on the product page, in option order', async () => {
    const parent = (await store.getMergedProductById('vs-parent'))!
    expect(parent.variantOffers?.map((offer) => offer.id)).toEqual(['vs-child-1', 'vs-child-2', 'vs-child-3', 'vs-child-5'])
    const [first, , unpriced] = parent.variantOffers!
    expect(first).toMatchObject({ price: 14.35, oldPrice: 15.5, stock: 5, sku: 'VS-C1' })
    expect(unpriced.priceUnavailable).toBe(true)
    expect(unpriced).not.toHaveProperty('price')
  })

  it('ignores a CMS override of the parent technical specs', async () => {
    await db.keyValueSetting.create({
      data: { key: 'product-overrides', value: { 'vs-parent': { technicalSpecs: { __variantGroupsJson: groups('vs-child-1', 'vs-plain') } } } },
    })
    const parent = (await store.getMergedProductById('vs-parent'))!
    expect(parent.variantOffers?.map((offer) => offer.id)).toEqual(['vs-child-1', 'vs-child-2', 'vs-child-3', 'vs-child-5'])
    expect(parent.price).toBe(12.15)
    expect(parent.stock).toBe(12)
    // The shade list served to the page is the DB one as well.
    expect(parent.technicalSpecs?.__variantGroupsJson).toBe(groups('vs-child-1', 'vs-child-2', 'vs-child-3', 'vs-child-5'))
  })

  it('keeps the DB shade list when an override drops the parent technical specs', async () => {
    await db.keyValueSetting.create({
      data: { key: 'product-overrides', value: { 'vs-parent': { technicalSpecs: { Volume: '60 ml' } } } },
    })
    const parent = (await store.getMergedProductById('vs-parent'))!
    expect(parent.technicalSpecs).toEqual({ Volume: '60 ml', __variantGroupsJson: groups('vs-child-1', 'vs-child-2', 'vs-child-3', 'vs-child-5') })
    const refreshed = (await store.getDbProductsPaginated({ ids: ['vs-parent'] })).products[0]
    expect(refreshed.technicalSpecs?.__variantGroupsJson).toBe(groups('vs-child-1', 'vs-child-2', 'vs-child-3', 'vs-child-5'))
  })
})

describe("a product's own URL", () => {
  it('leads a validly linked child to its parent', async () => {
    expect(await store.getVariantChildRoute('vs-child-1')).toEqual({ kind: 'shade', parentId: 'vs-parent' })
    expect(await store.getVariantChildRoute('vs-child-3')).toEqual({ kind: 'shade', parentId: 'vs-parent' })
  })

  it('is not found for a child whose link is not valid', async () => {
    for (const id of ['vs-child-off', 'vs-child-arch', 'vs-child-stale']) {
      expect(await store.getVariantChildRoute(id), id).toEqual({ kind: 'not_found' })
    }
  })

  it('is the product itself for parents, legacy and plain products', async () => {
    for (const id of ['vs-parent', 'vs-legacy', 'vs-plain', 'vs-missing']) {
      expect(await store.getVariantChildRoute(id), id).toEqual({ kind: 'product' })
    }
  })

  it('follows DB rows only, not CMS overrides', async () => {
    await db.keyValueSetting.create({
      data: { key: 'product-overrides', value: {
        'vs-child-1': { technicalSpecs: {} },
        'vs-plain': { technicalSpecs: { __variantParentId: 'vs-parent' } },
      } },
    })
    expect(await store.getVariantChildRoute('vs-child-1')).toEqual({ kind: 'shade', parentId: 'vs-parent' })
    expect(await store.getVariantChildRoute('vs-plain')).toEqual({ kind: 'product' })
  })
})

describe('a product with legacy variants', () => {
  it('is served exactly as the plain storefront normalization serves it', async () => {
    const { mapDbToProduct, applyProductOverride, getProductOverrides } = store
    const { STOREFRONT_PRODUCT_SELECT } = await import('@/lib/product-overrides-mapping')
    const { attachCampaignOffersFromDb, readPromoCampaigns } = await import('@/lib/promo-campaigns')
    const { toStorefrontProducts } = await import('@/lib/product-sellability')
    const row = await db.product.findUniqueOrThrow({ where: { id: 'vs-legacy' }, select: STOREFRONT_PRODUCT_SELECT })
    const overrides = await getProductOverrides()
    const expected: Product[] = toStorefrontProducts(await attachCampaignOffersFromDb(db, [applyProductOverride(mapDbToProduct(row), overrides['vs-legacy'])], await readPromoCampaigns(db)))
    expect(await store.getMergedProductById('vs-legacy')).toEqual(expected[0])
    const listed = (await store.getDbProductsPaginated({ take: 200 })).products.find((product) => product.id === 'vs-legacy')
    expect(listed).toEqual(expected[0])
    expect(expected[0]).toMatchObject({ price: 20, oldPrice: 25, sku: 'VS-LEGACY' })
  })
})
