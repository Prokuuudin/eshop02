import { expect, test, type Page } from '@playwright/test'
import { connectE2eDatabase } from './database'
import { E2E_CUSTOMER, loginAs } from './helpers'

// One public card with shades, each shade an existing stock product (own SKU, EAN, price, stock,
// cart line). All fixtures are synthetic.
const BRAND = 'E2E Shade Brand'
const PARENT = 'e2e-vlp-parent'
const SHADE = 'e2e-vlp-shade-60'
const SHADE_ALT = 'e2e-vlp-shade-61'
const SOLD_OUT = 'e2e-vlp-shade-71'
const UNPRICED = 'e2e-vlp-shade-83'
const STALE = 'e2e-vlp-shade-stale'
const LEGACY = 'e2e-vlp-legacy'
const PARENT_TITLE = 'E2E Shade Color'
const SHADE_TITLE = `${PARENT_TITLE} — 6.0`
const SHADE_SKU = 'E2E-VLP-60'
const SHADE_EAN = '4000000000601'
const SHADE_AMOUNTS = ['12.34', '12,34', '14.20', '14,20', '11.11', '11,11', '15.67', '15,67', '9.87', '9,87']
// Lv texts of ProductStock: the chosen shade has 3 left; the parent sums its sellable shades (3 + 7).
const SHADE_STOCK_TEXT = 'Atlicis 3 gab. — pasteidzieties!'
const ALL = [PARENT, SHADE, SHADE_ALT, SOLD_OUT, UNPRICED, STALE, LEGACY]

const shadeGroups = JSON.stringify([{
  name: 'Toņa numurs', required: true, displayType: 'imageSquares',
  options: [
    { value: '6.0', productId: SHADE, image: '/placeholder.png' },
    { value: '6.1', productId: SHADE_ALT, image: '/placeholder.png' },
    { value: '7.1', productId: SOLD_OUT, image: '/placeholder.png' },
    { value: '8.3', productId: UNPRICED, image: '/placeholder.png' },
  ],
}])
const legacyGroups = JSON.stringify([{
  name: 'Izmērs', required: true, displayType: 'imageSquares',
  options: [{ value: 'S', image: '/placeholder.png' }, { value: 'L', priceAdjustment: 4.5, image: '/placeholder.png' }],
}])

const signIn = async (page: Page): Promise<void> => {
  await loginAs(page, E2E_CUSTOMER)
  await page.addInitScript((user) => {
    window.localStorage.setItem('eshop_current_user', JSON.stringify(user))
  }, { id: E2E_CUSTOMER.id, email: E2E_CUSTOMER.email, platformRole: 'customer' })
}

/** A variant square by its exact value (the accessible name also holds the image alt and any adjustment). */
const square = (page: Page, value: string) =>
  page.locator('.product-variant-selector__square').filter({ has: page.getByText(value, { exact: true }) })
/** The page's own add-to-cart control (the wishlist button and product cards reuse the class). */
const addToCart = (page: Page) => page.locator('.product-detail__actions .add-to-cart__combo .add-to-cart__button')

type SavedCart = { state: { details: Record<string, { id: string; title: string; titleLv?: string; selectedVariants?: unknown; price: number; sku?: string }> } }
const savedCart = async (page: Page): Promise<SavedCart['state']['details']> =>
  page.evaluate(() => (JSON.parse(window.localStorage.getItem('cart-store') ?? '{"state":{"details":{}}}') as SavedCart).state.details)

test.beforeAll(async () => {
  const client = await connectE2eDatabase()
  try {
    const insert = `INSERT INTO "Product" (id, title, "titleEn", "titleLv", brand, category, image, price, stock, "isActive", sku, barcode, "externalId", "erpPriceMissing", "technicalSpecs", "bulkPricingTiers", "updatedAt")
      VALUES ($1,$2,$2,$2,'${BRAND}','hair','/placeholder.png',$3,$4,true,$5,$6,$7,$8,$9,$10,now())
      ON CONFLICT (id) DO NOTHING`
    const shadeSpecs = JSON.stringify({ __variantParentId: PARENT })
    await client.query(insert, [PARENT, PARENT_TITLE, 1, 0, null, null, null, false, JSON.stringify({ __variantGroupsJson: shadeGroups }), null])
    await client.query(insert, [SHADE, SHADE_TITLE, 12.34, 3, SHADE_SKU, SHADE_EAN, null, false, shadeSpecs, JSON.stringify([{ quantity: 10, pricePerUnit: 11.11 }])])
    await client.query(insert, [SHADE_ALT, `${PARENT_TITLE} — 6.1`, 14.2, 7, 'E2E-VLP-61', null, null, false, shadeSpecs, null])
    await client.query(insert, [SOLD_OUT, `${PARENT_TITLE} — 7.1`, 9.87, 0, 'E2E-VLP-71', null, null, false, shadeSpecs, null])
    // ERP product without an ERP price: not sellable, whatever its stock.
    await client.query(insert, [UNPRICED, `${PARENT_TITLE} — 8.3`, 15.67, 40, 'E2E-VLP-83', null, 'E2E-VLP-ERP-83', true, shadeSpecs, null])
    // Marked for the parent, but the parent does not list it: no valid link.
    await client.query(insert, [STALE, `${PARENT_TITLE} — 9.9`, 15.67, 5, 'E2E-VLP-99', null, null, false, shadeSpecs, null])
    await client.query(insert, [LEGACY, 'E2E Legacy Size', 20, 50, 'E2E-VLP-LEGACY', null, null, false, JSON.stringify({ __variantGroupsJson: legacyGroups }), null])
  } finally {
    await client.end()
  }
})

test.afterAll(async () => {
  const client = await connectE2eDatabase()
  try {
    await client.query('DELETE FROM "Product" WHERE id = ANY($1)', [ALL])
  } finally {
    await client.end()
  }
})

test.describe('guest on the parent', () => {
  test('sees the shades and no price anywhere: HTML, JSON-LD and RSC payload', async ({ page }) => {
    for (const headers of [{}, { RSC: '1' }] as Array<Record<string, string>>) {
      const response = await page.request.get(`/lv/product/${PARENT}`, { headers })
      expect(response.status()).toBe(200)
      const body = await response.text()
      for (const amount of SHADE_AMOUNTS) expect(body, amount).not.toContain(amount)
      expect(body).not.toMatch(/\\?"(?:price|oldPrice)\\?":\s*\\?"?\d/)
      expect(body).toContain('Toņa numurs')
      if (!headers.RSC) {
        const jsonLd = [...body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gu)].map((match) => match[1]).join('\n')
        expect(jsonLd).toContain('"@type":"Product"')
        expect(jsonLd).not.toContain('"offers"')
      }
    }
  })

  test('can choose a shade, and adding to the cart asks to sign in like any product', async ({ page }) => {
    await page.goto(`/lv/product/${PARENT}`)
    await square(page, '6.0').click()
    await expect(page.locator('.product-detail__sku-value')).toHaveText(SHADE_SKU)
    const text = await page.locator('body').innerText()
    for (const amount of SHADE_AMOUNTS) expect(text).not.toContain(amount)
    await addToCart(page).click()
    await expect(page.locator('.auth-gate-dialog')).toBeVisible()
    expect(await savedCart(page)).toEqual({})
  })
})

test.describe('signed-in client on the parent', () => {
  test('adds the chosen shade by its own id and title, only after choosing', async ({ page }) => {
    await signIn(page)
    await page.goto(`/lv/product/${PARENT}`)
    const addButton = addToCart(page)
    await expect(page.locator('.product-detail__prices')).toBeVisible()
    await expect(addButton).toBeDisabled()
    await expect(page.locator('.product-detail__sku-value')).toHaveCount(0)
    await expect(page.locator('.product-detail__stock')).not.toContainText(SHADE_STOCK_TEXT)
    await expect(page.locator('.product-detail__bulk-pricing')).not.toContainText('11,11')

    await square(page, '6.0').click()
    await expect(page.locator('.product-detail__sku-value')).toHaveText(SHADE_SKU)
    await expect(page.locator('.product-detail__barcode-value')).toHaveText(SHADE_EAN)
    await expect(page.locator('.product-detail__stock')).toHaveText(SHADE_STOCK_TEXT)
    // The shown volume tiers are the shade's, the ones the cart applies.
    await expect(page.locator('.product-detail__bulk-pricing')).toContainText('11,11')
    await expect(page.locator('.product-detail__prices')).toContainText('12,34')
    await expect(addButton).toBeEnabled()

    await addButton.click()
    await expect.poll(async () => Object.keys(await savedCart(page))).toContain(SHADE)
    expect(Object.keys(await savedCart(page))).not.toContain(PARENT)
    const line = (await savedCart(page))[SHADE]
    expect(line).toMatchObject({ id: SHADE, title: SHADE_TITLE, price: 12.34, sku: SHADE_SKU })
    expect(line.selectedVariants).toBeUndefined()
  })

  test('shows a sold-out or unpriced shade as unavailable and does not select it', async ({ page }) => {
    await signIn(page)
    await page.goto(`/lv/product/${PARENT}`)
    for (const value of ['7.1', '8.3']) {
      const option = square(page, value)
      await expect(option).toBeDisabled()
      await expect(option).toHaveAttribute('aria-checked', 'false')
      await expect(option).toContainText('Nav pieejams')
    }
    await expect(square(page, '6.0')).toBeEnabled()
    await expect(addToCart(page)).toBeDisabled()
  })
})

test.describe("a shade's own URL", () => {
  test('opens the parent with that shade chosen', async ({ page }) => {
    await signIn(page)
    await page.goto(`/lv/product/${SHADE}`)
    await expect(page).toHaveURL(new RegExp(`/lv/product/${PARENT}\\?shade=${SHADE}$`))
    await expect(square(page, '6.0')).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('.product-detail__sku-value')).toHaveText(SHADE_SKU)
    await expect(addToCart(page)).toBeEnabled()
  })

  test('does not preselect an unavailable shade', async ({ page }) => {
    await page.goto(`/lv/product/${SOLD_OUT}`)
    await expect(page).toHaveURL(new RegExp(`/lv/product/${PARENT}\\?shade=${SOLD_OUT}$`))
    await expect(square(page, '7.1')).toHaveAttribute('aria-checked', 'false')
  })

  test('is not found for a shade without a valid link', async ({ page }) => {
    await page.goto(`/lv/product/${STALE}`)
    await expect(page.locator('.not-found__title')).toBeVisible()
    expect(page.url()).toContain(`/lv/product/${STALE}`)
  })
})

test.describe('a product with legacy variants', () => {
  test('keeps its selector, adjustment and variant cart line', async ({ page }) => {
    await signIn(page)
    await page.goto(`/lv/product/${LEGACY}`)
    const addButton = addToCart(page)
    await expect(page.locator('.product-detail__sku-value')).toHaveText('E2E-VLP-LEGACY')
    await expect(addButton).toBeDisabled()
    await square(page, 'L').click()
    await expect(page.locator('.product-variant-selector')).toContainText('4,50')
    await expect(page.locator('.product-detail__prices')).toContainText('24,50')
    await addButton.click()
    const key = `${LEGACY}::Izmērs=L`
    await expect.poll(async () => Object.keys(await savedCart(page))).toContain(key)
    expect((await savedCart(page))[key]).toMatchObject({ id: LEGACY, price: 24.5, selectedVariants: [{ groupName: 'Izmērs', value: 'L', priceAdjustment: 4.5 }] })
  })
})
