/**
 * Synthetic sample letters for checking the mailing layout without sending anything: HTML, plain
 * text and a complete `.eml` message (opened by the owner in a mail program). The `.eml` is built
 * by nodemailer's in-memory stream transport — no SMTP connection, no network, no change to the
 * shop's mail delivery (lib/mailer.ts). Used by scripts/render-mailing-samples.ts and tests.
 *
 * All names, addresses and images are synthetic (example.test); the images do not exist.
 */
import nodemailer from 'nodemailer'
import { applyDocumentVars, legacyNotificationDocument, renderVars, type MailDocument } from '@/lib/mailings/document'
import { renderMailDocument, type RenderedEmail } from '@/lib/mailings/render-document'
import { NOTIFICATION_ACCENT, OPEN_LINK_TEXT, renderBroadcastEmail } from '@/lib/mailings/render-email'

export const SAMPLE_SITE_URL = 'https://shop.example.test'
export const SAMPLE_IMAGES = [
  'broadcast-banner-00000000-0000-4000-8000-000000000001.png',
  'broadcast-banner-00000000-0000-4000-8000-000000000002.jpg',
] as const
const SAMPLE_UNSUB = `${SAMPLE_SITE_URL}/api/newsletter/unsubscribe?email=customer%40example.test&token=sample`
const sampleSrc = (asset: string): string => `${SAMPLE_SITE_URL}/api/media/${asset}`

/** A marketing letter with every block type, as the stage 3b editor will produce it. */
export const SAMPLE_MARKETING_DOCUMENT: MailDocument = {
  version: 1,
  preheader: 'Winter offer inside',
  blocks: [
    { id: 't1', type: 'text', content: [
      { type: 'heading', level: 2, children: [{ text: 'Hello {first_name}' }] },
      { type: 'paragraph', children: [{ text: 'Plain, ' }, { text: 'bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: ', ' }, { text: 'underlined', underline: true }, { text: ' — ' }, { text: 'catalog', link: '/lv/catalog' }, { text: '.' }] },
      { type: 'list', ordered: false, items: [[{ text: 'First' }], [{ text: 'Second', bold: true }]] },
      { type: 'list', ordered: true, items: [[{ text: 'One' }], [{ text: 'Two' }]] },
    ] },
    { id: 'i1', type: 'image', asset: SAMPLE_IMAGES[0], alt: 'Winter banner', link: 'https://partner.example/offer?a=1&b=2' },
    { id: 'd1', type: 'divider' },
    { id: 't2', type: 'text', content: [{ type: 'heading', level: 3, children: [{ text: 'More' }] }, { type: 'paragraph', children: [{ text: 'Line 1\nLine 2' }] }] },
    { id: 'i2', type: 'image', asset: SAMPLE_IMAGES[1], alt: 'Second image' },
    { id: 'b1', type: 'button', label: 'Shop now', link: '/lv/sale', align: 'center' },
  ],
}

export type MailingSample = RenderedEmail & { name: string; subject: string; eml: Buffer }

async function toEml(subject: string, letter: RenderedEmail, unsubUrl: string | null): Promise<Buffer> {
  const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
  const info = await composer.sendMail({
    from: 'Shop <shop@example.test>',
    to: 'customer@example.test',
    subject,
    html: letter.html,
    text: letter.text,
    headers: unsubUrl ? { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined,
  })
  return info.message as Buffer
}

export async function buildMailingSamples(): Promise<MailingSample[]> {
  const vars = { first_name: 'Anna', last_name: 'Example', email: 'customer@example.test' }
  const options = { siteUrl: SAMPLE_SITE_URL, assetSrc: sampleSrc }
  const entries: { name: string; subject: string; letter: RenderedEmail; unsubUrl: string | null }[] = [
    {
      name: 'marketing-document',
      subject: renderVars('Winter offer for {first_name}', vars),
      letter: renderMailDocument(applyDocumentVars(SAMPLE_MARKETING_DOCUMENT, vars), { ...options, unsubUrl: SAMPLE_UNSUB }),
      unsubUrl: SAMPLE_UNSUB,
    },
    {
      name: 'marketing-legacy-body',
      subject: 'Old form: text and banner',
      letter: renderBroadcastEmail({ body: 'Hello Anna,\nthis is the old plain text form.\n\nSecond paragraph.', banner: { src: sampleSrc(SAMPLE_IMAGES[0]), alt: 'Banner', link: 'https://partner.example/offer' }, unsubUrl: SAMPLE_UNSUB }),
      unsubUrl: SAMPLE_UNSUB,
    },
    {
      name: 'notification-promo',
      subject: 'Promo notification',
      letter: renderMailDocument(legacyNotificationDocument('Promo notification', 'New season prices.', '/lv/sale', OPEN_LINK_TEXT), { ...options, unsubUrl: SAMPLE_UNSUB, accent: NOTIFICATION_ACCENT.promo }),
      unsubUrl: SAMPLE_UNSUB,
    },
    {
      name: 'notification-info',
      subject: 'Service notification',
      letter: renderMailDocument(legacyNotificationDocument('Service notification', 'Your order status has changed.', '/lv/account/orders', OPEN_LINK_TEXT), { ...options, unsubUrl: null, accent: NOTIFICATION_ACCENT.info }),
      unsubUrl: null,
    },
  ]
  return Promise.all(entries.map(async (entry) => ({ name: entry.name, subject: entry.subject, ...entry.letter, eml: await toEml(entry.subject, entry.letter, entry.unsubUrl) })))
}
