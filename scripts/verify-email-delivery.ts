import { randomUUID } from 'node:crypto'
import { sendCampaignEmailOnce, sendEmail } from '../lib/mailer'
import { TEST_FOOTER_PATH, TEST_SUBJECT_PREFIX, buildTestLetter } from '../lib/mailings/test-letter'

type MailpitMessage = {
  ID?: string
  Subject?: string
  To?: Array<{ Address?: string }>
}

type MailpitList = { messages?: MailpitMessage[] }

async function waitFor(apiUrl: string, subject: string, recipient: string): Promise<string> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const response = await fetch(`${apiUrl}/api/v1/messages`)
    if (!response.ok) throw new Error(`Mailpit API returned ${response.status}`)
    const body = await response.json() as MailpitList
    const found = body.messages?.find((message) => message.Subject === subject && message.To?.some((to) => to.Address === recipient))
    if (found?.ID) return found.ID
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Mailpit did not receive ${subject}`)
}

/** Stage 5c: a test letter through the same one-shot transport, as the test route sends it. */
async function verifyTestLetter(apiUrl: string): Promise<void> {
  const recipient = `test-letter-${randomUUID()}@example.test`
  const built = buildTestLetter({
    subject: `Test letter ${randomUUID()} for {first_name}`,
    doc: { version: 1, preheader: 'Preview', blocks: [
      { id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'Hello {first_name}' }] }] },
      { id: 'b', type: 'button', label: 'Shop', link: '/lv/sale', align: 'center' },
    ] },
    type: 'promo', siteUrl: 'https://shop.test', assetSrc: () => '',
  })
  if (!built.ok) throw new Error(built.error)
  const { letter } = built
  const result = await sendCampaignEmailOnce(recipient, letter.subject, letter.html, { text: letter.text, correlationId: randomUUID() })
  if (result !== 'smtp_accepted') throw new Error(`Test letter was not accepted: ${result}`)
  const id = await waitFor(apiUrl, letter.subject, recipient)
  const headers = await (await fetch(`${apiUrl}/api/v1/message/${encodeURIComponent(id)}/headers`)).json() as Record<string, unknown>
  if (Object.keys(headers).some((name) => name.toLowerCase().startsWith('list-unsubscribe'))) throw new Error('Test letter carries List-Unsubscribe')
  const detail = await (await fetch(`${apiUrl}/api/v1/message/${encodeURIComponent(id)}`)).json() as { HTML?: string; Text?: string }
  if (!letter.subject.startsWith(TEST_SUBJECT_PREFIX) || !detail.HTML?.includes('Hello Anna') || !detail.HTML.includes(`https://shop.test${TEST_FOOTER_PATH}`)
    || !detail.Text?.includes('https://shop.test/lv/sale') || /token=/u.test(`${detail.HTML}${detail.Text}`)) {
    throw new Error('Test letter content differs from the expected rendering')
  }
  console.log(`Mailpit test letter verified: ${id}`)
}

async function main(): Promise<void> {
  const apiUrl = (process.env.MAILPIT_API_URL ?? 'http://127.0.0.1:8025').replace(/\/$/, '')
  const recipient = `email-lifecycle-${randomUUID()}@example.test`
  const subject = `Email lifecycle ${randomUUID()}`
  const link = 'https://shop.test/auth/reset-password?token=delivery-probe'

  await sendEmail(recipient, subject, `<h1>Delivery probe</h1><a href="${link}">Continue</a>`)

  const deadline = Date.now() + 20_000
  let delivered: MailpitMessage | undefined
  while (Date.now() < deadline && !delivered) {
    const response = await fetch(`${apiUrl}/api/v1/messages`)
    if (!response.ok) throw new Error(`Mailpit API returned ${response.status}`)
    const body = await response.json() as MailpitList
    delivered = body.messages?.find((message) =>
      message.Subject === subject && message.To?.some((to) => to.Address === recipient),
    )
    if (!delivered) await new Promise((resolve) => setTimeout(resolve, 250))
  }

  if (!delivered?.ID) throw new Error(`Mailpit did not receive ${subject}`)
  const detailResponse = await fetch(`${apiUrl}/api/v1/message/${encodeURIComponent(delivered.ID)}`)
  if (!detailResponse.ok) throw new Error(`Mailpit message API returned ${detailResponse.status}`)
  const raw = JSON.stringify(await detailResponse.json())
  if (!raw.includes(link)) throw new Error('Delivered message does not contain the lifecycle link')

  console.log(`Mailpit delivery verified: ${delivered.ID}`)
  await verifyTestLetter(apiUrl)
}

void main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
