import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectE2eDatabase } from './database'
import { E2E_CUSTOMER, E2E_PRODUCT_ID, loginAs, setUiLanguage } from './helpers'

// Two options of one product must be told apart wherever the product is named.
const PRODUCT = 'e2e-variant-label'
const TITLE = 'E2E GALAXY LABEL CHAIR'
const PLAIN_VALUE = 'BASE XM'
// Markup characters, and as long as the longest label of the real catalog.
const MARKUP_VALUE = 'XT <b>A&B</b> 5" melns ar hroma kāju un balstu'
const GROUPS = [{ name: 'BASE', required: true, displayType: 'imageSquares', options: [
  { value: PLAIN_VALUE, priceAdjustment: 46.04, preselected: true }, { value: MARKUP_VALUE, priceAdjustment: -42.5 },
] }]
const COMPANY_ID = 'e2e-variant-label-co'
const LANGUAGES = [
  { language: 'ru', prefix: '', group: 'Основа', select: 'Выбрать для оформления', increase: 'Увеличить количество', openCart: 'Открыть корзину', saveTemplate: 'Сохранить как шаблон' },
  { language: 'lv', prefix: '/lv', group: 'Bāze', select: 'Izvēlēties pasūtīšanai', increase: 'Palielināt daudzumu', openCart: 'Atvērt grozu', saveTemplate: 'Saglabāt kā veidni' },
  { language: 'en', prefix: '/en', group: 'Base', select: 'Select for checkout', increase: 'Increase quantity', openCart: 'Open cart', saveTemplate: 'Save as template' },
] as const
let openedCheckoutGate = false

type Db = Awaited<ReturnType<typeof connectE2eDatabase>>
const withDb = async <T>(run: (client: Db) => Promise<T>): Promise<T> => {
  const client = await connectE2eDatabase()
  try { return await run(client) } finally { await client.end() }
}
const setGroups = (groups: unknown) => withDb((db) => db.query('UPDATE "Product" SET "technicalSpecs" = $2 WHERE id = $1',
  [PRODUCT, JSON.stringify({ __variantGroupsJson: JSON.stringify(groups) })]))
const setCompany = (companyId: string | null) => withDb((db) => db.query('UPDATE "User" SET "companyId" = $2, "teamRole" = $3 WHERE id = $1',
  [E2E_CUSTOMER.id, companyId, companyId && 'buyer']))

test.describe.configure({ mode: 'default' })

test.beforeAll(() => withDb(async (db) => {
  await db.query(`INSERT INTO "Product" (id, title, "titleEn", "titleLv", brand, category, image, price, stock, "isActive", badges, "technicalSpecs", "updatedAt")
    VALUES ($1, $2, $2, $2, 'E2E Chairs', 'equipment', '/placeholder.png', 781, 100, true, '{}', $3, now())
    ON CONFLICT (id) DO UPDATE SET "isActive" = true, stock = 100, "technicalSpecs" = EXCLUDED."technicalSpecs"`,
    [PRODUCT, TITLE, JSON.stringify({ __variantGroupsJson: JSON.stringify(GROUPS) })])
  // Checkout is closed (fail-closed) until the GrinS gate says otherwise; an empty test database has no gate.
  const gate = await db.query(`INSERT INTO "KeyValueSetting" (key, value, "updatedAt") VALUES ('grins-prices-only-maintenance', '{"checkoutClosed": false}', now())
    ON CONFLICT (key) DO NOTHING RETURNING key`)
  openedCheckoutGate = (gate.rowCount ?? 0) > 0
}))

const removeOrders = (db: Db) => db.query<{ id: string }>(`SELECT id FROM "Order" WHERE "userId" = $1 AND items::text LIKE $2`, [E2E_CUSTOMER.id, `%${PRODUCT}%`])
  .then(async ({ rows }) => {
    const ids = [rows.map(({ id }) => id)]
    for (const table of ['Invoice', 'StockAllocation', 'OrderNotificationOutbox', 'OrderStatusRecord']) {
      await db.query(`DELETE FROM "${table}" WHERE "orderId" = ANY($1)`, ids)
    }
    await db.query('DELETE FROM "Order" WHERE id = ANY($1)', ids)
  })

test.afterAll(() => withDb(async (db) => {
  await removeOrders(db)
  await db.query('DELETE FROM "Product" WHERE id = $1', [PRODUCT])
  if (openedCheckoutGate) await db.query(`DELETE FROM "KeyValueSetting" WHERE key = 'grins-prices-only-maintenance'`)
}))

const signIn = async (page: Page, companyId?: string): Promise<void> => {
  await loginAs(page, E2E_CUSTOMER)
  await page.addInitScript((user) => window.localStorage.setItem('eshop_current_user', JSON.stringify(user)),
    { id: E2E_CUSTOMER.id, email: E2E_CUSTOMER.email, name: E2E_CUSTOMER.name, platformRole: 'customer', ...(companyId ? { companyId, teamRole: 'buyer' } : {}) })
}
const origin = (baseURL: string | undefined) => ({ origin: new URL(baseURL ?? 'http://localhost:3005').origin })
const placeOrder = async (page: Page, baseURL: string | undefined, values: string[]): Promise<string> => {
  const line = (value: string) => ({ id: PRODUCT, quantity: 1, selectedVariants: [{ groupName: 'BASE', value }] })
  const response = await page.request.post('/api/orders', { headers: origin(baseURL), data: { order: {
    firstName: 'E2E', lastName: 'Variant', email: 'e2e-variant@example.test', phone: '+37120000000',
    address: 'Rencēnu 10A', city: 'Riga', postalCode: 'LV-1073', country: 'LV', legalDetails: { customerType: 'individual' },
    deliveryMethod: 'pickup', pickupStoreId: 'riga-office', paymentMethod: 'bank', language: 'lv',
    items: [...values.map(line), { id: E2E_PRODUCT_ID, quantity: 1 }],
  } } })
  expect(response.status()).toBe(200)
  return (await response.json() as { orderId: string }).orderId
}
/** Both options are named, in full, in the language of the page; the product without options has no such line. */
const expectOptions = async (scope: Locator, group: string): Promise<void> => {
  const labels = scope.locator('.variant-label')
  await expect(labels).toHaveText([`${group}: ${PLAIN_VALUE}`, `${group}: ${MARKUP_VALUE}`], { timeout: 30_000 })
  for (const label of await labels.all()) {
    // Readable on a phone as well: at most three lines, not a column of single words.
    expect(await label.evaluate((node) => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight))).toBeLessThanOrEqual(3)
    expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth && getComputedStyle(node).textOverflow !== 'ellipsis')).toBe(true)
  }
}
const expectNoSidewaysScroll = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
}

for (const { language, prefix, group, select, increase, openCart, saveTemplate } of LANGUAGES) {
  test(`both carts and the checkout summary name the option of each line, ${language}`, async ({ page }) => {
    await setUiLanguage(page, language)
    await signIn(page)
    await page.goto(`${prefix}/product/${PRODUCT}`)
    for (const value of [PLAIN_VALUE, MARKUP_VALUE]) {
      await page.getByRole('radio', { name: value }).click()
      await page.locator('.add-to-cart__button:visible').first().click()
      await page.waitForFunction((needle) => window.localStorage.getItem('cart-store')?.includes(JSON.stringify(needle).slice(1, -1)), `${PRODUCT}::BASE=${value}`)
    }
    await page.goto(`${prefix}/product/${E2E_PRODUCT_ID}`)
    await page.locator('.add-to-cart__button:visible').first().click()
    await page.waitForFunction((id) => window.localStorage.getItem('cart-store')?.includes(id), E2E_PRODUCT_ID)

    await page.goto(`${prefix}/cart`)
    const cart = page.locator('.cart__item-list')
    await expect(cart.locator('.cart__item')).toHaveCount(3)
    await expectOptions(cart, group)
    for (const value of [PLAIN_VALUE, MARKUP_VALUE]) {
      await expect(page.getByRole('checkbox', { name: `${select}: ${TITLE}, ${group}: ${value}`, exact: true })).toBeVisible()
    }
    await expectNoSidewaysScroll(page)

    await page.goto(`${prefix}/`)
    await page.getByRole('button', { name: new RegExp(openCart) }).filter({ visible: true }).first().click()
    await expect(page.locator('.cart-drawer__item')).toHaveCount(3)
    await expectOptions(page.locator('.cart-drawer'), group)

    await page.goto(`${prefix}/checkout`)
    const summary = page.locator('.checkout__summary-items')
    await expect(summary.locator('.checkout__summary-item')).toHaveCount(3)
    await expectOptions(summary, group)
    for (const value of [PLAIN_VALUE, MARKUP_VALUE]) {
      await expect(summary.getByRole('button', { name: `${increase}: ${TITLE}, ${group}: ${value}`, exact: true })).toBeVisible()
    }
    await expectNoSidewaysScroll(page)
  })

  test(`the account names the ordered options even after they left the catalog, ${language}`, async ({ page, baseURL }) => {
    await setUiLanguage(page, language)
    await signIn(page, COMPANY_ID)
    await setCompany(COMPANY_ID)
    try {
      const ids: string[] = []
      for (const values of [[MARKUP_VALUE], [MARKUP_VALUE], [PLAIN_VALUE, MARKUP_VALUE]]) ids.push(await placeOrder(page, baseURL, values))
      // A product is suggested again once it was bought at least three times at regular intervals.
      await withDb((db) => db.query(`UPDATE "Order" AS o SET "createdAt" = now() - interval '30 days' * (4 - i.n)
        FROM unnest($1::text[]) WITH ORDINALITY AS i(id, n) WHERE o.id = i.id`, [ids]))
      const orderId = ids[2]
      await setGroups([{ name: 'Pamatne', required: true, options: [{ value: 'Cits' }] }])
      const number = `E2E-${orderId}-${language}`
      const issued = await page.request.post('/api/invoices', { headers: origin(baseURL), data: { id: number, invoiceNumber: number, companyId: COMPANY_ID, orderId } })
      expect(issued.status()).toBe(200)

      await page.goto(`${prefix}/account`)
      const card = page.locator('article').filter({ hasText: `№ ${orderId}` })
      await expectOptions(card, group)
      await expect(page.locator('.reorder-suggestions .variant-label')).toHaveText(`${group}: ${MARKUP_VALUE}`)
      await expectNoSidewaysScroll(page)

      await card.getByRole('button', { name: saveTemplate }).click()
      await page.getByRole('dialog').getByRole('textbox').press('Enter')
      await page.goto(`${prefix}/account/templates`)
      await expectOptions(page.locator('.template-card'), group)
      await expectNoSidewaysScroll(page)

      await page.goto(`${prefix}/account/invoices`)
      await page.getByText(number).first().click()
      await expectOptions(page.locator('#main-content'), group)
    } finally {
      await setGroups(GROUPS)
      await setCompany(null)
      await withDb(removeOrders)
    }
  })
}
