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

async function makeDraft(page: Page, name: string, type: 'promo' | 'info', channel: 'email' | 'app' | 'both', letter: object = {}) {
  const response = await page.request.post('/api/admin/mailings/drafts', { headers: origin, data: {
    scenario: type === 'promo' ? 'marketing' : 'notification', name,
    content: {
      version: 1, subject: name, document: mailDocument, card, type, channel, attachments: [],
      audience: type === 'promo' ? { kind: 'marketing_all' } : { kind: 'accounts', userIds: [E2E_CUSTOMER.id] },
      ...letter,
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

// The letter of the report: a text, and an image block nobody filled in.
const unfinishedLetter = { subject: '', document: { version: 1, blocks: [...mailDocument.blocks, { id: 'empty-image', type: 'image', asset: '', alt: '' }] } }
// Both scenarios stay mounted: only the one on screen counts.
const reasons = (page: Page) => page.locator('.mailing-blockers li').filter({ visible: true })
const ESTIMATE = '**/api/admin/mailings/scheduled/estimate'
const estimateOf = (recipients: number, overLimit = false) => ({ json: { estimate: { recipients, email: recipients, app: 0, overLimit } } })

/** The autosave of the letter without its empty image block; start waiting before removing it. */
const savedWithoutImage = (page: Page) => page.waitForResponse(response => response.ok() && response.request().method() !== 'GET'
  && response.url().includes('/api/admin/mailings/drafts/') && !(response.request().postData() ?? 'empty-image').includes('empty-image'))

/** One eligible marketing recipient in the disposable database. */
async function giveConsent() {
  const db = await connectE2eDatabase()
  try {
    await db.query('UPDATE "User" SET "marketingConsent" = true WHERE id = $1', [E2E_CUSTOMER.id])
  } finally { await db.end() }
}

test.describe('scheduled mailing admin', () => {
  test.skip(process.env.MAILINGS_SCHEDULING_ENABLED !== 'true', 'Requires explicitly enabled isolated scheduling API')
  test.describe.configure({ timeout: 180_000 })

  test('plans a marketing draft through Riga clock changes, edits, refreshes a conflict and cancels', async ({ page }) => {
    await seedView(page, 'en')
    const draft = await makeDraft(page, 'E2E scheduled marketing', 'promo', 'both')
    await page.goto('/en/admin/mailings?draft=' + draft.id)
    await page.getByRole('radio', { name: 'Schedule', exact: true }).check()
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
    // The new image takes the subject as its description: nothing to fill in.
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const privatePreview = page.getByRole('dialog').getByRole('img', { name: 'Edited synthetic subject', exact: true })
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

  test('counts the audience by itself, names every reason and becomes available once they are gone', async ({ page }) => {
    await giveConsent()
    await seedView(page, 'ru')
    const draft = await makeDraft(page, 'E2E readiness', 'promo', 'email', unfinishedLetter)
    const counts: string[] = []
    page.on('request', request => { if (request.url().endsWith('/scheduled/estimate')) counts.push(request.postData() ?? '') })
    await page.goto('/ru/admin/mailings?draft=' + draft.id)
    await page.getByRole('radio', { name: 'Запланировать', exact: true }).check()
    const plan = page.getByRole('button', { name: 'Запланировать отправку', exact: true })
    await expect(page.locator('.schedule-count')).toContainText(/Предварительно · Получатели [1-9]/u)
    await expect(page.getByRole('button', { name: 'Проверить аудиторию' })).toHaveCount(0)
    expect(counts).toHaveLength(1)
    expect(Object.keys(JSON.parse(counts[0])).sort()).toEqual(['audience', 'channel', 'scenario', 'type'])

    await expect(reasons(page)).toHaveText(['Введите тему письма.', 'Выберите изображение (блок 2).', 'Укажите дату и время отправки.'])
    await expect(plan).toBeDisabled()
    await expect(plan).toHaveAccessibleDescription(/Выберите изображение \(блок 2\)\./u)
    const blocks = page.locator('.mail-editor__block').filter({ visible: true })
    await expect(blocks.nth(1)).toHaveClass(/border-destructive/u)
    await expect(blocks.nth(0)).not.toHaveClass(/border-destructive/u)

    // Writing the letter never counts again.
    await page.getByRole('textbox', { name: 'Тема письма', exact: true }).fill('Синтетическая тема')
    await blocks.nth(0).locator('[contenteditable="true"]').click()
    await page.keyboard.type(' дополнение')
    await expect(reasons(page)).toHaveText(['Выберите изображение (блок 2).', 'Укажите дату и время отправки.'])
    const time = page.getByLabel('Дата и время в Риге', { exact: false })
    await time.fill('2026-01-15T12:00')
    await expect(reasons(page)).toHaveText(['Выберите изображение (блок 2).', 'Выберите время в будущем.'])
    await time.fill('2099-01-15T12:00')
    await expect(reasons(page)).toHaveText(['Выберите изображение (блок 2).'])
    await expect(plan).toBeDisabled()
    const saved = savedWithoutImage(page)
    await blocks.nth(1).getByRole('button', { name: 'Удалить блок' }).click()
    await expect(plan).toBeEnabled()
    await expect(reasons(page)).toHaveCount(0)
    // The draft saved itself meanwhile, longer than the pause before a count.
    await saved
    expect(counts).toHaveLength(1)

    // Another audience is counted, and the button waits for its own count.
    await page.getByLabel('Аудитория расписания').selectOption('subscribers_no_account')
    await expect(plan).toBeDisabled()
    await expect(plan).toBeEnabled()
    expect(counts).toHaveLength(2)
    await page.getByLabel('Аудитория расписания').selectOption('marketing_all')
    await expect(plan).toBeDisabled()
    await expect(plan).toBeEnabled()
    await plan.click()
    await page.getByRole('link', { name: 'Открыть запланированные рассылки' }).click()
    await expect(page.locator('#scheduled-detail')).toContainText('E2E readiness')
    await page.getByRole('button', { name: 'Отменить', exact: true }).click()
    await page.getByRole('button', { name: 'Отменить рассылку', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Открыть черновик' })).toBeVisible()
  })

  test('a late count never replaces the current one, and quick changes are counted once', async ({ page }) => {
    await seedView(page, 'en')
    const draft = await makeDraft(page, 'E2E count race', 'promo', 'email')
    const asked: string[] = []
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(ESTIMATE, async route => {
      const { audience } = route.request().postDataJSON() as { audience: { list?: string; segment?: string } }
      const name = audience.list ?? audience.segment ?? ''
      asked.push(name)
      if (name === 'marketing_all') {
        await held
        // The page may have aborted this request already.
        await route.fulfill(estimateOf(111)).catch(() => undefined)
        return
      }
      await route.fulfill(estimateOf(name === 'vip' ? 9 : 7))
    })
    await page.goto('/en/admin/mailings?draft=' + draft.id)
    await page.getByRole('radio', { name: 'Schedule', exact: true }).check()
    await page.getByLabel('Date and time in Riga', { exact: false }).fill('2099-01-15T12:00')
    const plan = page.getByRole('button', { name: 'Schedule mailing', exact: true })
    await expect.poll(() => asked).toEqual(['marketing_all'])
    await expect(reasons(page)).toHaveText(['Wait until the recipients are counted.'])
    await expect(plan).toBeDisabled()
    const audience = page.getByLabel('Scheduled audience')
    await audience.selectOption('subscribers_no_account')
    const count = page.locator('.schedule-count')
    await expect(count).toContainText('Recipients 7')
    await expect(plan).toBeEnabled()
    release()
    await page.waitForTimeout(700)
    await expect(count).toContainText('Recipients 7')

    asked.length = 0
    await audience.selectOption('broadcast_segment')
    await page.getByLabel('Segment', { exact: true }).selectOption('vip')
    await expect(count).toContainText('Recipients 9')
    expect(asked).toEqual(['vip'])
  })

  test('the limit and a failed count block scheduling until they are resolved', async ({ page }) => {
    await seedView(page, 'lv')
    const draft = await makeDraft(page, 'E2E count failure', 'promo', 'email')
    let mode: 'offline' | 'limit' | 'server' | 'ok' = 'offline'
    await page.route(ESTIMATE, async route => {
      if (mode === 'offline') return route.abort('connectionfailed')
      if (mode === 'server') return route.fulfill({ status: 500, json: { error: 'internal_error' } })
      return route.fulfill(estimateOf(mode === 'limit' ? 501 : 3, mode === 'limit'))
    })
    await page.goto('/lv/admin/mailings?draft=' + draft.id)
    await page.getByRole('radio', { name: 'Ieplānot', exact: true }).check()
    await page.getByLabel('Datums un laiks Rīgā', { exact: false }).fill('2099-01-15T12:00')
    const plan = page.getByRole('button', { name: 'Ieplānot nosūtīšanu', exact: true })
    const retry = page.getByRole('button', { name: 'Saskaitīt vēlreiz', exact: true })
    for (const next of ['server', 'limit'] as const) {
      await expect(page.getByRole('alert').filter({ hasText: 'Neizdevās saskaitīt saņēmējus.' })).toBeVisible()
      await expect(reasons(page)).toHaveText(['Neizdevās saskaitīt saņēmējus. Saskaitiet vēlreiz.'])
      await expect(plan).toBeDisabled()
      mode = next
      await retry.click()
    }
    await expect(reasons(page)).toHaveText(['Atļauti ne vairāk kā 500 saņēmēji. Sašauriniet auditoriju.'])
    await expect(plan).toBeDisabled()
    mode = 'ok'
    await page.getByLabel('Ieplānotā auditorija').selectOption('subscribers_no_account')
    await expect(page.locator('.schedule-count')).toContainText('Saņēmēji 3')
    await expect(plan).toBeEnabled()
  })

  test('sending now explains itself the same way and keeps the server checks', async ({ page }) => {
    await giveConsent()
    await seedView(page, 'ru')
    const draft = await makeDraft(page, 'E2E send now', 'promo', 'email', unfinishedLetter)
    const subject = 'Синтетическая отправка ' + Date.now()
    let mode: 'offline' | 'limit' = 'offline'
    await page.route('**/api/admin/marketing-audience', async route => {
      if (mode === 'offline') return route.abort('connectionfailed')
      const response = await route.fetch()
      const summary = await response.json()
      if (mode === 'limit') summary.audiences.marketing_all.eligible = 501
      return route.fulfill({ response, json: summary })
    })
    await page.goto('/ru/admin/mailings?draft=' + draft.id)
    const send = page.getByRole('button', { name: /^Отправить: \d+$/u })
    await expect(reasons(page)).toHaveText(['Введите тему письма.', 'Выберите изображение (блок 2).', 'Не удалось подсчитать получателей. Повторите подсчёт.'])
    await expect(send).toBeDisabled()
    await expect(send).toHaveAccessibleDescription(/Введите тему письма\./u)
    await expect(page.locator('.mail-editor__block').nth(1)).toHaveClass(/border-destructive/u)
    mode = 'limit'
    await page.getByRole('button', { name: 'Повторить подсчёт', exact: true }).click()
    await expect(reasons(page)).toHaveText(['Введите тему письма.', 'Выберите изображение (блок 2).', 'Не более 500 получателей. Сузьте выборку.'])
    await page.getByRole('textbox', { name: 'Тема письма', exact: true }).fill(subject)
    const saved = savedWithoutImage(page)
    await page.locator('.mail-editor__block').nth(1).getByRole('button', { name: 'Удалить блок' }).click()
    await expect(reasons(page)).toHaveText(['Не более 500 получателей. Сузьте выборку.'])
    await expect(send).toBeDisabled()
    await page.unroute('**/api/admin/marketing-audience')
    await saved
    await page.reload()
    await expect(send).toBeEnabled()
    await expect(reasons(page)).toHaveCount(0)

    // The form is only a hint: the server refuses an unfinished letter by itself.
    const unfinished = await makeDraft(page, 'E2E refused', 'promo', 'email', { ...unfinishedLetter, subject: 'Synthetic' })
    const refused = await page.request.post('/api/admin/broadcast', {
      headers: { ...origin, 'Idempotency-Key': crypto.randomUUID() }, data: { draftId: unfinished.id, draftRevision: unfinished.revision },
    })
    expect(refused.status()).toBe(400)
    const planned = await page.request.post(scheduled, { headers: origin, data: {
      draftId: unfinished.id, draftRevision: unfinished.revision, time: { localTime: '2099-01-15T12:00' }, audience: { kind: 'broadcast_list', list: 'marketing_all' },
    } })
    expect(planned.status()).toBe(400)

    // Only into a local mail catcher (E2E_MAILPIT_URL); without one nothing is sent.
    const mailpit = process.env.E2E_MAILPIT_URL
    if (!mailpit) return
    expect(new URL(mailpit).hostname).toBe('127.0.0.1')
    await send.click()
    await page.getByRole('button', { name: 'Отправить', exact: true }).click()
    await expect(page.getByText('Отправка завершена.', { exact: false }).first()).toBeVisible()
    const inbox = await (await page.request.get(mailpit + '/api/v1/messages')).json() as { messages: { Subject: string; To: { Address: string }[] }[] }
    const letters = inbox.messages.filter(({ Subject }) => Subject === subject)
    expect(letters.map(({ To }) => To[0].Address)).toEqual([E2E_CUSTOMER.email])
  })

  test('a service notification asks for its confirmation, for both ways of sending', async ({ page }) => {
    await seedView(page, 'en')
    const db = await connectE2eDatabase()
    try {
      await db.query('UPDATE "User" SET "notificationsSubscribed" = true, "notificationChannel" = $1 WHERE id = $2', ['both', E2E_CUSTOMER.id])
    } finally { await db.end() }
    const draft = await makeDraft(page, 'E2E service reasons', 'info', 'both', { card: { title: '', message: '', image: '', link: '' } })
    await page.goto('/en/admin/mailings?draft=' + draft.id)
    const card = ['Enter the account title.', 'Enter the account text.']
    const confirm = 'Confirm that this is a service message, not advertising.'
    await expect(reasons(page)).toHaveText([...card, confirm])
    await page.getByRole('radio', { name: 'Schedule', exact: true }).check()
    await expect(reasons(page)).toHaveText([...card, confirm, 'Set the sending date and time.'])
    await expect(page.locator('.schedule-count')).toContainText('Estimated · Recipients 1')
    await page.getByRole('button', { name: /^Fill from the letter/u }).click()
    await page.getByRole('checkbox', { name: 'This is a service message, not advertising' }).check()
    await expect(reasons(page)).toHaveText(['Set the sending date and time.'])
    await page.getByLabel('Date and time in Riga', { exact: false }).fill('2099-01-15T12:00')
    await expect(page.getByRole('button', { name: 'Schedule mailing', exact: true })).toBeEnabled()
    // The scheduled recipients follow the ones picked in the form.
    await page.getByRole('button', { name: 'Clear all', exact: true }).click()
    await expect(reasons(page)).toHaveText(['Choose the recipients of the mailing.'])
    await expect(page.getByRole('button', { name: 'Schedule mailing', exact: true })).toBeDisabled()
  })

  test('limited staff cannot see schedule records', async ({ page }) => {
    await seedView(page, 'en', E2E_MANAGER)
    await page.goto('/en/admin/mailings/scheduled')
    await expect(page.getByRole('heading', { name: 'Scheduled mailings' })).toHaveCount(0)
    expect((await page.request.get(scheduled)).status()).toBe(403)
    const count = await page.request.post(scheduled + '/estimate', { headers: origin, data: {
      scenario: 'marketing', type: 'promo', channel: 'email', audience: { kind: 'broadcast_list', list: 'marketing_all' },
    } })
    expect(count.status()).toBe(403)
  })
})
