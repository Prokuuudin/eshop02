import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectE2eDatabase } from './database'
import { E2E_ADMIN, E2E_CUSTOMER, loginAs, setUiLanguage } from './helpers'

// "Buy X, get Y free" from the product card to the return. The release switch is read by the server
// under test, so the suite is run twice: with BUY_X_GET_Y_ENABLED=true and without it. Synthetic data.
const ENABLED = process.env.BUY_X_GET_Y_ENABLED?.trim() === 'true'
const BRAND = 'E2E Gift Brand'
const GATE_KEY = 'grins-prices-only-maintenance'
const PRODUCTS = [
  { id: 'e2e-gift-a', title: 'E2E Gift A', price: 12 },
  { id: 'e2e-gift-b', title: 'E2E Gift B', price: 10 },
  { id: 'e2e-gift-c', title: 'E2E Gift C', price: 8 },
  { id: 'e2e-gift-d', title: 'E2E Gift D', price: 100, brand: 'E2E Other Brand' },
]
const [A, B, C, D] = PRODUCTS
const campaign = {
  id: 'e2e-gift', name: 'E2E Gift', description: '', type: 'buy_x_get_y', discountPercent: 0, startDate: '2020-01-01', endDate: '2099-12-31', active: true,
  targetCategories: [], targetSubcategories: [], targetBrands: [BRAND], targetBrandLineIds: [], minOrderAmount: 0, productIds: [], excludedProductIds: [],
  giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, createdAt: '2020-01-01', updatedAt: '2020-01-01',
}

const sale = (id: string, discountPercent: number, brand: string) => ({ ...campaign, id, name: id, type: 'discount', discountPercent, targetBrands: [brand] })

type Db = Awaited<ReturnType<typeof connectE2eDatabase>>
const withDb = async <T>(run: (client: Db) => Promise<T>): Promise<T> => {
  const client = await connectE2eDatabase()
  try { return await run(client) } finally { await client.end() }
}
const setSetting = (key: string, value: unknown) => withDb((db) => db.query(
  `INSERT INTO "KeyValueSetting" (key, value, "updatedAt") VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()`,
  [key, JSON.stringify(value)],
))

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  await withDb(async (db) => {
    for (const { id, title, price, brand = BRAND } of PRODUCTS) {
      await db.query(`INSERT INTO "Product" (id, title, "titleEn", "titleLv", brand, category, image, price, stock, "isActive", "updatedAt")
        VALUES ($1,$2,$2,$2,$4,'hair','/placeholder.png',$3,100,true,now()) ON CONFLICT (id) DO NOTHING`, [id, title, price, brand])
    }
  })
  await setSetting(GATE_KEY, { checkoutClosed: false })
})
test.beforeEach(() => setSetting('promo-campaigns', [campaign]))
test.afterAll(() => withDb(async (db) => {
  const orders = (await db.query<{ id: string }>(`SELECT id FROM "Order" WHERE "userId" = $1 AND items::text LIKE '%e2e-gift-%'`, [E2E_CUSTOMER.id])).rows.map(({ id }) => id)
  for (const table of ['ReturnRequest', 'StockAllocation', 'OrderNotificationOutbox', 'OrderStatusRecord']) {
    await db.query(`DELETE FROM "${table}" WHERE "orderId" = ANY($1)`, [orders])
  }
  await db.query('DELETE FROM "Order" WHERE id = ANY($1)', [orders])
  await db.query('DELETE FROM "Product" WHERE id = ANY($1)', [PRODUCTS.map(({ id }) => id)])
  await db.query(`DELETE FROM "KeyValueSetting" WHERE key = 'promo-campaigns'`)
}))

const signIn = async (page: Page, cart: Array<{ id: string; title: string; price: number; quantity: number }> = []): Promise<void> => {
  await loginAs(page, E2E_CUSTOMER)
  await page.addInitScript(({ user, items }) => {
    window.localStorage.setItem('eshop_current_user', JSON.stringify(user))
    if (!window.localStorage.getItem('cart-store')) window.localStorage.setItem('cart-store', JSON.stringify({ state: { items }, version: 0 }))
  }, {
    user: { id: E2E_CUSTOMER.id, email: E2E_CUSTOMER.email, name: E2E_CUSTOMER.name, platformRole: 'customer' },
    items: cart.map((item) => ({ ...item, brand: BRAND, image: '/placeholder.png', category: 'hair', lineKey: item.id })),
  })
}
const one = (product: typeof A, quantity = 1) => ({ ...product, quantity })
/** "22,00 €" in any of the site's locales and kinds of spaces. */
const euro = (value: string): RegExp => new RegExp(`(^|[^\\d])${value.replace('.', '[.,]')}(?!\\d)`)

const fillCheckout = async (page: Page): Promise<void> => {
  await page.goto('/checkout')
  await expect(page.locator('#checkout-email')).toHaveValue(E2E_CUSTOMER.email)
  const cookies = page.getByRole('button', { name: 'Принять все' })
  if (await cookies.isVisible().catch(() => false)) await cookies.click()
  await page.locator('input[name="firstName"]').fill('E2E')
  await page.locator('input[name="lastName"]').fill('Customer')
  await page.locator('.phone-input input').fill('+37120000000')
  await page.locator('label[for="delivery-pickup"]').click()
  await page.locator('#pickup-store').click()
  await page.getByRole('option', { name: /Renc/ }).first().click()
  await page.locator('#checkout-terms').click()
}
const submit = (page: Page): Locator => page.locator('button[type="submit"][form="checkout-form"]')
const orderIdFrom = async (page: Page): Promise<string> => {
  await page.waitForURL(/\/order\/[^/?]+/, { timeout: 30_000 })
  return decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!)
}
const orderRow = (id: string) => withDb(async (db) => (await db.query<{ subtotal: string; discount: string; total: string }>(
  'SELECT subtotal, discount, total FROM "Order" WHERE id = $1', [id])).rows[0])

test.describe('switch on', () => {
  test.skip(!ENABLED, 'needs BUY_X_GET_Y_ENABLED=true')

  for (const [language, prefix, terms] of [
    ['ru', '', 'При покупке 3 шт. товаров акции 1 шт. с самой низкой ценой — бесплатно'],
    ['lv', '/lv', 'Pērkot 3 gab. akcijas preču, 1 gab. ar zemāko cenu — bez maksas'],
    ['en', '/en', 'Buy 3 items of this offer, get 1 with the lowest price free'],
  ] as const) {
    test(`the product page names the offer and the units needed, ${language}`, async ({ page }) => {
      await setUiLanguage(page, language)
      await signIn(page)
      await page.goto(`${prefix}/product/${A.id}`)
      const offer = page.locator('.product-detail__info .product-campaign-offers__gift').first()
      await expect(offer).toContainText('2+1')
      await expect(offer).toContainText(terms)
    })
  }

  test('a guest learns nothing about the offer', async ({ request }) => {
    const html = await (await request.get(`/product/${A.id}`)).text()
    expect(html).toContain(A.title)
    expect(html).not.toContain('giftOffers')
    expect(html).not.toContain('product-campaign-offers__gift')
  })

  test('the cart counts again on every change of quantity and selection', async ({ page }) => {
    await setUiLanguage(page, 'ru')
    await signIn(page, [one(A), one(C)])
    await page.goto('/cart')
    const row = (title: string) => page.locator('.cart__item').filter({ hasText: title })
    const total = page.locator('.cart__summary-total-value')
    await expect(page.locator('.cart__summary-gift')).toContainText('добавьте ещё 1 шт. товаров акции — 1 шт. будет бесплатно')
    await expect(page.locator('.gift-note')).toHaveCount(0)
    await expect(total).toHaveText(euro('20.00'))

    await row(A.title).getByRole('button', { name: '+' }).click()
    await expect(row(C.title).locator('.gift-note')).toContainText('1 шт. бесплатно')
    await expect(row(C.title).locator('.gift-note')).toContainText(euro('8.00'))
    await expect(row(A.title).locator('.gift-note')).toHaveCount(0)
    await expect(page.locator('.gift-hints')).toHaveCount(0)
    await expect(total).toHaveText(euro('24.00'))

    await row(C.title).getByRole('checkbox').click()
    await expect(page.locator('.gift-note')).toHaveCount(0)
    await expect(total).toHaveText(euro('24.00'))
    await row(C.title).getByRole('checkbox').click()
    await expect(page.locator('.gift-note')).toHaveCount(1)
    await row(A.title).getByRole('button', { name: '−' }).click()
    await expect(page.locator('.gift-note')).toHaveCount(0)
    await expect(total).toHaveText(euro('20.00'))
  })

  test('order, its page, the admin list and a return all know the free unit', async ({ page, browser }) => {
    await setUiLanguage(page, 'ru')
    await signIn(page, [one(A), one(B), one(C)])
    await fillCheckout(page)
    await expect(page.locator('.checkout__summary-item').filter({ hasText: C.title }).locator('.gift-note')).toContainText('1 шт. бесплатно')
    await submit(page).click()
    const id = await orderIdFrom(page)
    expect(await orderRow(id)).toEqual({ subtotal: '30.00', discount: '8.00', total: '22.00' })
    await expect(page.locator('.gift-note')).toHaveCount(1)
    await expect(page.locator('.gift-note')).toContainText(euro('8.00'))

    // The bank transfer has arrived and the campaign is over: the return follows the order's terms.
    await withDb((db) => db.query(`UPDATE "Order" SET "paymentStatus" = 'paid' WHERE id = $1`, [id]))
    await setSetting('promo-campaigns', [])
    await page.reload()
    await page.getByRole('button', { name: 'Запросить возврат' }).click()
    const dialog = page.getByRole('dialog')
    const refund = dialog.locator('.return-dialog__refund')
    await dialog.getByRole('checkbox', { name: C.title }).click()
    await expect(refund).toContainText(euro('0.00'))
    await dialog.getByRole('checkbox', { name: C.title }).click()
    await dialog.getByRole('checkbox', { name: A.title }).click()
    await expect(refund).toContainText(euro('4.00'))
    await dialog.getByRole('combobox').click()
    await page.getByRole('option', { name: 'Передумал' }).click()
    await dialog.getByRole('button', { name: 'Отправить заявку' }).click()
    await expect(dialog).toBeHidden()
    const saved = await withDb((db) => db.query<{ refundAmount: string }>('SELECT "refundAmount" FROM "ReturnRequest" WHERE "orderId" = $1', [id]))
    expect(saved.rows.map((row) => Number(row.refundAmount))).toEqual([4])

    const context = await browser.newContext()
    const admin = await context.newPage()
    await setUiLanguage(admin, 'ru')
    await loginAs(admin, E2E_ADMIN)
    await admin.addInitScript((user) => window.localStorage.setItem('eshop_current_user', JSON.stringify(user)),
      { id: E2E_ADMIN.id, email: E2E_ADMIN.email, name: E2E_ADMIN.name, platformRole: 'admin' })
    const orders = await admin.request.get(`/api/admin/orders?search=${encodeURIComponent(id)}`)
    const listed = (await orders.json()).orders.find((order: { id: string }) => order.id === id)
    expect(listed.items.map((item: { promotionDiscountedUnits?: number }) => item.promotionDiscountedUnits ?? 0)).toEqual([0, 0, 1])
    await context.close()
  })

  test('a gift and a percentage share one line and add up with another brand', async ({ page }) => {
    await setSetting('promo-campaigns', [campaign, sale('Sale 25', 25, BRAND), sale('Sale 35', 35, 'E2E Other Brand')])
    await setUiLanguage(page, 'ru')
    await signIn(page, [one(A, 4), one(D)])
    await page.goto('/cart')
    // Three units make the group, the fourth has 25%: 12 + 3; the other brand has 35%.
    await expect(page.locator('.cart__summary-total-value')).toHaveText(euro('98.00'))
    await expect(page.locator('.gift-note')).toHaveCount(1)
    await expect(page.locator('.gift-note')).toContainText('1 шт. бесплатно')
    await expect(page.locator('.gift-note')).toContainText(euro('12.00'))
    await fillCheckout(page)
    await submit(page).click()
    const id = await orderIdFrom(page)
    expect(await orderRow(id)).toEqual({ subtotal: '148.00', discount: '50.00', total: '98.00' })
    await expect(page.locator('.gift-note')).toContainText(euro('12.00'))
    await withDb((db) => db.query(`UPDATE "Order" SET "paymentStatus" = 'paid' WHERE id = $1`, [id]))
    await page.reload()
    await page.getByRole('button', { name: 'Запросить возврат' }).click()
    const refund = page.getByRole('dialog').locator('.return-dialog__refund')
    await page.getByRole('dialog').getByRole('checkbox', { name: D.title }).click()
    await expect(refund).toContainText(euro('65.00'))
  })

  test('a campaign that ended before the order asks the customer to agree to the new total', async ({ page }) => {
    await setUiLanguage(page, 'ru')
    await signIn(page, [one(A), one(B), one(C)])
    await fillCheckout(page)
    await expect(page.locator('.gift-note')).toHaveCount(1)
    await setSetting('promo-campaigns', [])
    await submit(page).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Сумма заказа изменилась')
    await expect(dialog.locator('.checkout__changed-total')).toContainText(euro('22.00'))
    await expect(dialog.locator('.checkout__changed-total')).toContainText(euro('30.00'))
    await dialog.getByRole('button', { name: 'Оформить с новой суммой' }).click()
    expect(await orderRow(await orderIdFrom(page))).toEqual({ subtotal: '30.00', discount: '0.00', total: '30.00' })
  })
})

test('sales on two brands add up', async ({ page }) => {
  await setSetting('promo-campaigns', [sale('Sale 25', 25, BRAND), sale('Sale 35', 35, 'E2E Other Brand')])
  await setUiLanguage(page, 'ru')
  await signIn(page, [one(B, 10), one(D)])
  await page.goto('/cart')
  await expect(page.locator('.cart__summary-total-value')).toHaveText(euro('140.00'))
  await fillCheckout(page)
  await submit(page).click()
  expect(await orderRow(await orderIdFrom(page))).toEqual({ subtotal: '200.00', discount: '60.00', total: '140.00' })
})

test.describe('switch off', () => {
  test.skip(ENABLED, 'needs BUY_X_GET_Y_ENABLED unset')

  test('an active campaign in the database changes nothing in the shop', async ({ page }) => {
    await setUiLanguage(page, 'ru')
    await signIn(page, [one(A), one(B), one(C)])
    await page.goto(`/product/${A.id}`)
    await expect(page.locator('.product-detail__prices').first()).toContainText(euro('12.00'))
    await expect(page.locator('.product-campaign-offers__gift')).toHaveCount(0)
    const evaluated = page.waitForResponse('**/api/promo/campaigns/evaluate')
    await page.goto('/cart')
    expect(await (await evaluated).json()).toEqual({ discount: 0, eligibleAmount: 0, freeShipping: false })
    await expect(page.locator('.gift-note, .gift-hints')).toHaveCount(0)
    await expect(page.locator('.cart__summary-total-value')).toHaveText(euro('30.00'))
    await fillCheckout(page)
    await submit(page).click()
    expect(await orderRow(await orderIdFrom(page))).toEqual({ subtotal: '30.00', discount: '0.00', total: '30.00' })
  })

  test('a percent campaign keeps working next to it', async ({ page }) => {
    await setSetting('promo-campaigns', [campaign, { ...campaign, id: 'e2e-percent', name: 'Percent', type: 'discount', discountPercent: 10 }])
    await setUiLanguage(page, 'ru')
    await signIn(page, [one(A), one(B), one(C)])
    await page.goto('/cart')
    await expect(page.locator('.cart__summary-total-value')).toHaveText(euro('27.00'))
    await expect(page.locator('.gift-note, .gift-hints')).toHaveCount(0)
  })
})

test('saving a campaign while the option lists fail to load does not switch it off', async ({ page }) => {
  await setUiLanguage(page, 'ru')
  await loginAs(page, E2E_ADMIN)
  await page.addInitScript((user) => window.localStorage.setItem('eshop_current_user', JSON.stringify(user)),
    { id: E2E_ADMIN.id, email: E2E_ADMIN.email, name: E2E_ADMIN.name, platformRole: 'admin' })
  await page.route('**/api/admin/promo-options', (route) => route.fulfill({ status: 500, json: { error: 'server_error' } }))
  await page.goto('/admin/marketing/campaigns')
  await expect(page.getByText('Не удалось загрузить списки брендов')).toBeVisible()
  await page.getByRole('button', { name: 'Изменить', exact: true }).click()
  const request = page.waitForRequest((candidate) => candidate.method() === 'PUT' && candidate.url().includes('/api/admin/campaigns/'))
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  expect((await request).postDataJSON()).toMatchObject({ type: 'buy_x_get_y', active: true })
})
