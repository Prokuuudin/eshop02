import { expect, request as playwrightRequest, test, type Page } from '@playwright/test'
import { connectE2eDatabase } from './database'
import { E2E_ADMIN, E2E_CUSTOMER, loginAs, setUiLanguage } from './helpers'

// A chair with base options that change the price, as in the production catalog.
const PRODUCT = 'e2e-variant-chair'
const TITLE = 'E2E PANDA GALAXY BASIC'
const GROUPS = [
  { name: 'Bāze', required: true, displayType: 'imageSquares', options: [
    { value: 'BASE XT', priceAdjustment: -42.5, image: '/placeholder.png' },
    { value: 'BASE XM', priceAdjustment: 46.04, image: '/placeholder.png' },
    { value: 'BASE XC', priceAdjustment: 0, preselected: true, image: '/placeholder.png' },
  ] },
]
let openedCheckoutGate = false

type Db = Awaited<ReturnType<typeof connectE2eDatabase>>
const withDb = async <T>(run: (client: Db) => Promise<T>): Promise<T> => {
  const client = await connectE2eDatabase()
  try { return await run(client) } finally { await client.end() }
}
const setGroups = (groups: unknown) => withDb((db) => db.query('UPDATE "Product" SET "technicalSpecs" = $2 WHERE id = $1',
  [PRODUCT, JSON.stringify({ __variantGroupsJson: JSON.stringify(groups) })]))
/** "827,04 €" in any of the site's locales, with or without a thousands separator. */
const euro = (value: string): RegExp => new RegExp(`(^|[^\\d])${value.replace('.', '[.,]')}(?!\\d)`)

test.describe.configure({ mode: 'default' })
// A browser always sends Origin on a POST; the CSRF guard refuses a mutating request without it.
const postOrder = (page: Page, baseURL: string | undefined, body: unknown) =>
  page.request.post('/api/orders', { data: body, headers: { origin: new URL(baseURL ?? 'http://localhost:3005').origin } })

const orderBody = (selectedVariants: unknown, extra: Record<string, unknown> = {}) => ({
  order: {
    firstName: 'E2E', lastName: 'Variant', email: 'e2e-variant@example.test', phone: '+37120000000',
    address: 'Rencēnu 10A', city: 'Riga', postalCode: 'LV-1073', country: 'LV', legalDetails: { customerType: 'individual' },
    deliveryMethod: 'pickup', pickupStoreId: 'riga-office', paymentMethod: 'bank', language: 'lv',
    items: [{ id: PRODUCT, quantity: 1, selectedVariants }], ...extra,
  },
})

test.beforeAll(() => withDb(async (db) => {
  await db.query(`INSERT INTO "Product" (id, title, "titleEn", "titleLv", brand, category, image, price, "oldPrice", stock, "isActive", badges, "technicalSpecs", "updatedAt")
    VALUES ($1, $2, $2, $2, 'E2E Chairs', 'equipment', '/placeholder.png', 781, 900, 100, true, '{}', $3, now())
    ON CONFLICT (id) DO UPDATE SET "isActive" = true, stock = 100, price = 781, "oldPrice" = 900, "technicalSpecs" = EXCLUDED."technicalSpecs"`,
    [PRODUCT, TITLE, JSON.stringify({ __variantGroupsJson: JSON.stringify(GROUPS) })])
  // Checkout is closed (fail-closed) until the GrinS gate says otherwise; an empty test database has no gate.
  const gate = await db.query(`INSERT INTO "KeyValueSetting" (key, value, "updatedAt") VALUES ('grins-prices-only-maintenance', '{"checkoutClosed": false}', now())
    ON CONFLICT (key) DO NOTHING RETURNING key`)
  openedCheckoutGate = (gate.rowCount ?? 0) > 0
}))

test.afterAll(() => withDb(async (db) => {
  const orders = (await db.query<{ id: string }>(`SELECT id FROM "Order" WHERE "userId" = $1 AND items::text LIKE $2`, [E2E_CUSTOMER.id, `%${PRODUCT}%`])).rows.map(({ id }) => id)
  for (const table of ['ReturnRequest', 'StockAllocation', 'OrderNotificationOutbox', 'OrderStatusRecord']) {
    await db.query(`DELETE FROM "${table}" WHERE "orderId" = ANY($1)`, [orders])
  }
  await db.query('DELETE FROM "Order" WHERE id = ANY($1)', [orders])
  await db.query('DELETE FROM "Product" WHERE id = $1', [PRODUCT])
  if (openedCheckoutGate) await db.query(`DELETE FROM "KeyValueSetting" WHERE key = 'grins-prices-only-maintenance'`)
}))

const signIn = async (page: Page): Promise<void> => {
  await loginAs(page, E2E_CUSTOMER)
  await page.addInitScript((user) => window.localStorage.setItem('eshop_current_user', JSON.stringify(user)),
    { id: E2E_CUSTOMER.id, email: E2E_CUSTOMER.email, name: E2E_CUSTOMER.name, platformRole: 'customer' })
}
const choose = (page: Page, value: string) =>
  page.locator('.product-variant-selector__square').filter({ has: page.getByText(value, { exact: true }) }).click()
const addToCart = async (page: Page): Promise<void> => {
  await page.locator('.product-detail__actions .add-to-cart__combo .add-to-cart__button').click()
  await page.waitForFunction((id) => window.localStorage.getItem('cart-store')?.includes(id), PRODUCT)
}
const fillCheckout = async (page: Page, prefix = ''): Promise<void> => {
  await page.goto(`${prefix}/checkout`)
  await expect(page.locator('#checkout-email')).toHaveValue(E2E_CUSTOMER.email)
  const cookies = page.getByRole('button', { name: /Принять все|Pieņemt visas|Accept all/ })
  if (await cookies.isVisible().catch(() => false)) await cookies.click()
  await page.locator('input[name="firstName"]').fill('E2E')
  await page.locator('input[name="lastName"]').fill('Customer')
  await page.locator('.phone-input input').fill('+37120000000')
  await page.locator('label[for="delivery-pickup"]').click()
  await page.locator('#pickup-store').click()
  await page.getByRole('option', { name: /Renc/ }).first().click()
  await page.locator('#checkout-terms').click()
}
const submit = (page: Page) => page.locator('button[type="submit"][form="checkout-form"]')

for (const [base, unit, old] of [['BASE XM', '827.04', '946.04'], ['BASE XT', '738.50', '857.50'], ['BASE XC', '781.00', '900.00']]) {
  test(`${base}: the page, both carts, checkout, the order and its refund show ${unit}`, async ({ page }) => {
    await setUiLanguage(page, 'ru')
    await signIn(page)
    await page.goto(`/product/${PRODUCT}`)
    await choose(page, base)
    const prices = page.locator('.product-detail__prices').first()
    await expect(prices).toContainText(euro(unit))
    await expect(prices).toContainText(euro(old))
    await addToCart(page)

    await page.getByRole('button', { name: /Открыть корзину/ }).first().click()
    await expect(page.locator('.cart-drawer__item-price')).toHaveText(euro(unit))

    await page.goto('/cart')
    await expect(page.locator('.cart__item-total')).toHaveText(euro(unit))
    await expect(page.locator('.cart__summary-total-value')).toHaveText(euro(unit))

    await fillCheckout(page)
    await expect(page.locator('.checkout__summary-item')).toContainText(euro(unit))
    await submit(page).click()
    await page.waitForURL(/\/order\/[^/?]+/, { timeout: 30_000 })
    const id = decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!)
    const order = await withDb(async (db) => (await db.query<{ subtotal: string; total: string; items: Array<{ price: number }> }>('SELECT subtotal, total, items FROM "Order" WHERE id = $1', [id])).rows[0])
    expect([order.subtotal, order.total, Number(order.items[0].price).toFixed(2)]).toEqual([unit, unit, unit])
    await expect(page.locator('#main-content')).toContainText(euro(unit))

    await withDb((db) => db.query(`UPDATE "Order" SET "paymentStatus" = 'paid' WHERE id = $1`, [id]))
    await page.reload()
    await page.getByRole('button', { name: 'Запросить возврат' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('checkbox', { name: new RegExp(TITLE) }).click()
    await expect(dialog.locator('.return-dialog__refund')).toContainText(euro(unit))
  })
}

for (const [language, prefix, message] of [
  ['ru', '', 'выбранный вариант больше недоступен'],
  ['lv', '/lv', 'izvēlētais variants vairs nav pieejams'],
  ['en', '/en', 'the chosen option is no longer available'],
] as const) {
  test(`an option withdrawn during checkout is refused with a message, ${language}`, async ({ page }) => {
    await setUiLanguage(page, language)
    await signIn(page)
    await page.goto(`${prefix}/product/${PRODUCT}`)
    await choose(page, 'BASE XM')
    await addToCart(page)
    await fillCheckout(page, prefix)
    await setGroups([{ ...GROUPS[0], options: GROUPS[0].options.filter(({ value }) => value !== 'BASE XM') }])
    try {
      const response = page.waitForResponse((candidate) => candidate.url().endsWith('/api/orders') && candidate.request().method() === 'POST')
      await submit(page).click()
      expect((await response).status()).toBe(400)
      await expect(page.getByText(message).first()).toBeVisible()
      await expect(page).toHaveURL(/\/checkout/)
    } finally {
      await setGroups(GROUPS)
    }
  })
}

test('a client is charged the base plus the chosen option, whatever the request claims', async ({ page, baseURL }) => {
  await loginAs(page, E2E_CUSTOMER)
  const forged = [{ groupName: 'Bāze', value: 'BASE XM', priceAdjustment: -700 }]
  const response = await postOrder(page, baseURL, orderBody(forged, { total: 1, subtotal: 1 }))
  expect(response.status()).toBe(200)
  const { orderId, order } = await response.json() as { orderId: string; order: { total: number; items: Array<{ price: number; variantLabel: string }> } }
  expect(order.total).toBe(827.04)
  expect(order.items[0]).toMatchObject({ price: 827.04, variantLabel: 'Bāze: BASE XM' })

  for (const prefix of ['', '/lv', '/en']) {
    await page.goto(`${prefix}/order/${orderId}`)
    await expect(page.locator('#main-content')).toContainText('BASE XM', { timeout: 30_000 })
    await expect(page.locator('#main-content')).toContainText(/827[,.]04/)
  }
})

test('an option the chair does not have, or no base at all, is refused', async ({ page, baseURL }) => {
  await loginAs(page, E2E_CUSTOMER)
  for (const selectedVariants of [[{ groupName: 'Bāze', value: 'BASE XZ' }], undefined]) {
    const response = await postOrder(page, baseURL, orderBody(selectedVariants))
    expect(response.status()).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_variant' })
  }
})

test('a guest cannot order, even though the product page offers the choice', async ({ baseURL }) => {
  const guest = await playwrightRequest.newContext({ baseURL })
  try {
    const page = await guest.get(`/lv/product/${PRODUCT}`)
    expect(page.status()).toBe(200)
    const response = await guest.post('/api/orders', { data: orderBody([{ groupName: 'Bāze', value: 'BASE XM' }]), headers: { origin: new URL(baseURL ?? 'http://localhost:3005').origin } })
    expect(response.status()).toBe(401)
  } finally {
    await guest.dispose()
  }
})

test('staff see the ordered configuration in the admin order list', async ({ page, baseURL }) => {
  await loginAs(page, E2E_CUSTOMER)
  const placed = await postOrder(page, baseURL, orderBody([{ groupName: 'Bāze', value: 'BASE XT' }]))
  expect(placed.status()).toBe(200)
  const { orderId } = await placed.json() as { orderId: string }
  await page.context().clearCookies()

  await loginAs(page, E2E_ADMIN)
  // Server gate: the DB session above. Client stores read the profile from localStorage.
  await page.addInitScript((admin) => {
    window.localStorage.setItem('eshop_current_user', JSON.stringify(admin))
  }, { id: E2E_ADMIN.id, email: E2E_ADMIN.email, name: E2E_ADMIN.name, platformRole: E2E_ADMIN.platformRole })
  await page.goto('/lv/admin/orders')
  const row = page.locator('button[aria-expanded]').filter({ hasText: orderId })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  await expect(page.locator('#main-content')).toContainText('BASE XT')

  // Staff add the chair once more: the base must be chosen before the line can be added.
  await page.getByRole('button', { name: /Rediģēt/ }).first().click()
  await page.getByPlaceholder(/Pievienot preci|Добавить товар|Add product/).fill('PANDA')
  // The search result, not the order row that also names the chair.
  await page.getByRole('button', { name: /PANDA GALAXY BASIC/ }).filter({ hasText: '€781.00' }).click()
  const picker = page.getByTestId('order-edit-variant-picker')
  const add = picker.getByRole('button', { name: 'Pievienot pasūtījumam' })
  await expect(picker).toBeVisible()
  await picker.getByRole('combobox', { name: 'Bāze' }).click()
  await page.getByRole('option', { name: /BASE XM/ }).click()
  await expect(add).toBeEnabled()
  await add.click()
  await page.getByRole('button', { name: 'Saglabāt izmaiņas' }).click()
  await expect(picker).toBeHidden()
  // The saved order is priced by the server: 738.50 + 827.04.
  await expect(page.locator('#main-content')).toContainText('BASE XM', { timeout: 30_000 })
  await expect(page.locator('#main-content')).toContainText(/1[\s ]?565[.,]54/)
})
