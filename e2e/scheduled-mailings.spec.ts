import { expect as playwrightExpect, test, type Page } from '@playwright/test'
import { connectE2eDatabase } from './database'
import { E2E_ADMIN, E2E_CUSTOMER, E2E_MANAGER, loginAs, setUiLanguage } from './helpers'

const expect = playwrightExpect.configure({ timeout: 25_000 })
const origin = { origin: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3005' }
const scheduled = '/api/admin/mailings/scheduled'
const mailDocument = { version: 1, blocks: [{ id: 'text', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'Synthetic scheduling test' }] }] }] }
const card = { title: 'Synthetic card', message: 'Synthetic account notification', image: '', link: '' }

async function seedView(page: Page, locale: 'ru' | 'en' | 'lv', actor = E2E_ADMIN) {
  await setUiLanguage(page, locale)
  await loginAs(page, actor)
  await page.addInitScript(({ user, language }) => {
    localStorage.setItem('eshop_users', JSON.stringify([user]))
    localStorage.setItem('eshop_current_user', JSON.stringify(user))
    localStorage.setItem('eshop_language', language)
  }, { user: actor, language: locale })
}

async function makeDraft(page: Page, name: string, type: 'promo' | 'info', channel: 'email' | 'app' | 'both') {
  const response = await page.request.post('/api/admin/mailings/drafts', { headers: origin, data: {
    scenario: type === 'promo' ? 'marketing' : 'notification', name,
    content: {
      version: 1, subject: name, document: mailDocument, card, type, channel, attachments: [],
      audience: type === 'promo' ? { kind: 'marketing_all' } : { kind: 'accounts', userIds: [E2E_CUSTOMER.id] },
    },
  } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return await response.json() as { id: string; revision: number }
}

function lastSunday(month: number): string {
  const last = new Date(Date.UTC(2099, month, 0))
  last.setUTCDate(last.getUTCDate() - last.getUTCDay())
  return last.toISOString().slice(0, 10)
}

test.describe('scheduled mailing admin', () => {
  test.skip(process.env.MAILINGS_SCHEDULING_ENABLED !== 'true', 'Requires explicitly enabled isolated scheduling API')
  test.describe.configure({ timeout: 180_000 })

  test('plans a marketing draft through Riga clock changes, edits, refreshes a conflict and cancels', async ({ page }) => {
    await seedView(page, 'en')
    const draft = await makeDraft(page, 'E2E scheduled marketing', 'promo', 'both')
    await page.goto('/en/admin/mailings?draft=' + draft.id)
    await page.getByRole('radio', { name: 'Schedule', exact: true }).check()
    await page.getByRole('button', { name: 'Check audience', exact: true }).click()
    await expect(page.getByText('Estimated · Recipients', { exact: false })).toBeVisible()
    const time = page.getByLabel('Date and time in Riga', { exact: false })
    await time.fill(lastSunday(3) + 'T03:30')
    await expect(page.getByRole('alert').filter({ hasText: 'does not exist in Riga' })).toBeVisible()
    await time.fill(lastSunday(10) + 'T03:30')
    await expect(page.getByRole('button', { name: 'Schedule mailing', exact: true })).toBeDisabled()
    await page.getByRole('radio', { name: 'Second occurrence (UTC+02:00)' }).check()
    await page.getByRole('button', { name: 'Schedule mailing', exact: true }).click()
    await page.getByRole('link', { name: 'Open scheduled mailings' }).click()
    await expect(page.locator('#scheduled-detail')).toContainText('E2E scheduled marketing')

    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByLabel('Email subject', { exact: true }).fill('Edited synthetic subject')
    await page.getByRole('button', { name: 'Image or banner', exact: true }).click()
    const uploadResult = page.waitForResponse(response => response.request().method() === 'POST' &&
      response.url().endsWith('/images'))
    await page.locator('section[aria-labelledby="scheduled-detail"] input[type="file"]').setInputFiles('public/mailings-guide/en/marketing.jpg')
    const upload = await uploadResult
    expect(upload.status()).toBe(201)
    await page.getByLabel('Image description', { exact: true }).fill('Synthetic preview')
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const privatePreview = page.getByRole('dialog').getByRole('img', { name: 'Synthetic preview', exact: true })
    await expect(privatePreview).toHaveAttribute('src', /\/api\/admin\/mailings\/scheduled\/.+\/images\//u)
    const imagePath = await privatePreview.getAttribute('src')
    if (!imagePath) throw new Error('Missing private image preview URL')
    const privateImage = await page.request.get(imagePath)
    expect(privateImage.status()).toBe(200)
    expect(privateImage.headers()['cache-control']).toContain('no-store')
    expect((await page.request.get('/api/media/' + imagePath.split('/').pop())).status()).toBe(404)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
    await expect(page.getByRole('paragraph').filter({ hasText: /^Edited synthetic subject$/u })).toBeVisible()
    const task = new URL(page.url()).searchParams.get('task')
    expect(task).toBeTruthy()
    const currentResponse = await page.request.get(scheduled + '/' + task)
    const { mailing } = await currentResponse.json()
    const moved = await page.request.patch(scheduled + '/' + task, { headers: origin, data: {
      action: 'reschedule', expectedRevision: mailing.revision, time: { localTime: '2099-01-15T12:00' },
    } })
    expect(moved.ok(), await moved.text()).toBeTruthy()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Cancel mailing', exact: true }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'This record changed' })).toBeVisible()
    await expect(page.getByText('2099-01-15 12:00 · Europe/Riga (UTC+02:00)', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Reschedule', exact: true }).click()
    await page.getByLabel('Date and time in Riga', { exact: false }).fill('2099-01-16T12:00')
    await page.getByRole('button', { name: 'Save new time' }).click()
    await expect(page.getByText('2099-01-16 12:00 · Europe/Riga (UTC+02:00)', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Cancel mailing', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Open draft' })).toBeVisible()
  })

  test('shows Russian and Latvian schedules at mobile width and supports every service channel', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await seedView(page, 'ru')
    const db = await connectE2eDatabase()
    try {
      await db.query('UPDATE "User" SET "notificationsSubscribed" = true, "notificationChannel" = $1 WHERE id = $2', ['both', E2E_CUSTOMER.id])
    } finally { await db.end() }
    const translations = { email: 'Только email', app: 'Только личный кабинет', both: 'Email и личный кабинет' }
    for (const channel of ['email', 'app', 'both'] as const) {
      const draft = await makeDraft(page, 'E2E service ' + channel, 'info', channel)
      if (channel === 'email') {
        await page.goto('/ru/admin/mailings?draft=' + draft.id)
        await page.getByRole('radio', { name: 'Запланировать', exact: true }).check()
        await page.getByRole('checkbox', { name: 'Это служебное сообщение, а не реклама' }).check()
        await page.getByRole('button', { name: 'Проверить аудиторию', exact: true }).click()
        await expect(page.getByText('Предварительно · Получатели 1', { exact: false })).toBeVisible()
        await page.getByLabel('Дата и время в Риге', { exact: false }).fill('2099-01-15T12:00')
        await page.getByRole('button', { name: 'Запланировать отправку' }).click()
        await page.getByRole('link', { name: 'Открыть запланированные рассылки' }).click()
        await expect(page.getByText('Запланирована · ' + translations[channel], { exact: true })).toBeVisible()
        continue
      }
      const created = await page.request.post(scheduled, { headers: origin, data: { draftId: draft.id, draftRevision: draft.revision,
        time: { localTime: '2099-01-15T12:00' }, audience: { kind: 'accounts_manual', ids: [E2E_CUSTOMER.id] } } })
      expect(created.ok(), await created.text()).toBeTruthy()
      const { mailing } = await created.json()
      await page.goto('/ru/admin/mailings/scheduled?task=' + mailing.taskId)
      await expect(page.getByRole('heading', { name: 'Запланированные рассылки' })).toBeVisible()
      await expect(page.getByText('Запланирована · ' + translations[channel], { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Оценить аудиторию' }).click()
      await expect(page.getByText('Предварительно · Получатели 1', { exact: false })).toBeVisible()
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      if (channel === 'app') {
        await page.getByRole('button', { name: 'Отправить сейчас', exact: true }).click()
        await page.getByRole('button', { name: 'Подтвердить запуск', exact: true }).click()
        await expect.poll(async () => {
          const result = await page.request.get(scheduled + '/' + mailing.taskId)
          return (await result.json()).mailing.revision
        }).toBe(2)
      }
    }
    await setUiLanguage(page, 'lv')
    await page.goto('/lv/admin/mailings/scheduled')
    await expect(page.getByRole('heading', { name: 'Ieplānotās izsūtnes' })).toBeVisible()
  })

  test('downloads the localized guide and prints each memo on one A4 page', async ({ page }) => {
    await seedView(page, 'en')
    const printPage = await page.context().newPage()
    try {
      for (const [locale, title] of [
        ['ru', 'Запланированные рассылки'], ['lv', 'Ieplānotās izsūtnes'], ['en', 'Scheduled mailings'],
      ]) {
        const guide = await page.request.get('/api/admin/mailings/guide/' + locale + '/guide')
        expect(guide.headers()['content-disposition']).toContain('guide-' + locale + '.html')
        expect(await guide.text()).toContain(title)
        const memo = await page.request.get('/api/admin/mailings/guide/' + locale + '/memo')
        expect(memo.headers()['content-disposition']).toContain('memo-' + locale + '.html')
        await printPage.setContent(await memo.text())
        const pdf = await printPage.pdf({ format: 'A4', preferCSSPageSize: true })
        expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/gu)).toHaveLength(1)
      }
    } finally { await printPage.close() }
  })

  test('limited staff cannot see schedule records', async ({ page }) => {
    await seedView(page, 'en', E2E_MANAGER)
    await page.goto('/en/admin/mailings/scheduled')
    await expect(page.getByRole('heading', { name: 'Scheduled mailings' })).toHaveCount(0)
    expect((await page.request.get(scheduled)).status()).toBe(403)
  })
})
