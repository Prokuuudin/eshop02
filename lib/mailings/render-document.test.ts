import { describe, expect, it } from 'vitest'
import { MAIL_LIMITS, applyDocumentVars, type MailDocument } from './document'
import { SAMPLE_IMAGES, SAMPLE_MARKETING_DOCUMENT, buildMailingSamples } from './mail-samples'
import { UNSUBSCRIBE_LABELS, UNSUBSCRIBE_TEXT, htmlByteLength, renderMailDocument, resolveMailLink } from './render-document'

const SITE = 'https://shop.test'
const UNSUB = 'https://shop.test/api/newsletter/unsubscribe?email=a%40b.lv&token=signed'
const options = { siteUrl: SITE, assetSrc: (asset: string) => `${SITE}/api/media/${asset}`, unsubUrl: UNSUB }

/**
 * Common limits of email clients that the layout must respect. This is a static check of the
 * generated HTML; it does not claim that a particular client renders it (stage 5 checks delivery).
 */
function expectEmailSafe(html: string): void {
  expect(html.startsWith('<!DOCTYPE html>')).toBe(true)
  for (const forbidden of [/<script/iu, /<style/iu, /<link/iu, /<form/iu, /<input/iu, /<iframe/iu, /<object/iu, /<embed/iu, /<svg/iu, /<video/iu,
    /\son[a-z]+=/iu, /javascript:/iu, /\sclass=/iu, /\sid=/iu, /display:\s*(flex|grid)/iu, /position:/iu, /background-image/iu, /url\(/iu, /@import/iu, /@font-face/iu]) {
    expect(html).not.toMatch(forbidden)
  }
  for (const [image] of html.matchAll(/<img\b[^>]*>/gu)) {
    expect(image).toMatch(/\ssrc="https:\/\//u)
    expect(image).toMatch(/\salt="[^"]+"/u)
    expect(image).toMatch(/\swidth="\d+"/u)
    expect(image).toContain('height:auto')
    expect(image).toContain('border:0')
  }
  for (const [, href] of html.matchAll(/\shref="([^"]*)"/gu)) expect(href).toMatch(/^https:\/\//u)
  // Layout tables are marked as presentation; the content column is 600 px and shrinks on mobile.
  for (const [table] of html.matchAll(/<table\b[^>]*>/gu)) expect(table).toContain('role="presentation"')
  expect(html).toContain('width="600"')
  expect(html).toContain('max-width:100%')
  expect(htmlByteLength(html)).toBeLessThanOrEqual(MAIL_LIMITS.renderedHtmlBytes)
}

describe('renderMailDocument', () => {
  const personal = applyDocumentVars(SAMPLE_MARKETING_DOCUMENT, { first_name: 'Anna', last_name: 'One', email: 'a@b.lv' })
  const { html, text } = renderMailDocument(personal, options)

  it('renders every block type in order', () => {
    const order = ['Hello Anna', '<strong>bold</strong>', '<em>italic</em>', '<u>underlined</u>', '<ul', '<ol', SAMPLE_IMAGES[0], 'border-top:1px solid #e5e7eb', '<h3', 'Line 1<br>Line 2', SAMPLE_IMAGES[1], 'Shop now']
    const positions = order.map((part) => html.indexOf(part))
    expect(positions.every((position) => position >= 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    expect(html).toMatch(/<h2 style="[^"]*">Hello Anna<\/h2>/u)
    expect(html).toContain('<li style="margin:0 0 4px"><strong>Second</strong></li>')
    expect(html).toContain('<ul style="margin:0 0 12px;padding:0 0 0 24px;list-style-type:disc">')
    expect(html).toContain('<ol style="margin:0 0 12px;padding:0 0 0 24px;list-style-type:decimal">')
  })

  it('makes internal links absolute and keeps external https links', () => {
    expect(html).toMatch(/<a href="https:\/\/shop\.test\/lv\/catalog" style="[^"]*">catalog<\/a>/u)
    expect(html).toContain('<a href="https://partner.example/offer?a=1&amp;b=2"><img src="https://shop.test/api/media/')
    expect(html).toMatch(/<a href="https:\/\/shop\.test\/lv\/sale" style="[^"]*">Shop now<\/a>/u)
    expect(resolveMailLink('/x', 'https://shop.test/')).toBe('https://shop.test/x')
    expect(resolveMailLink('https://a.test/y', 'https://shop.test')).toBe('https://a.test/y')
  })

  it('renders the button as a table cell (no CSS-only button)', () => {
    expect(html).toMatch(/<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"[^>]*><tr><td bgcolor="#4f46e5"/u)
  })

  it('adds a hidden preheader and the approved unsubscribe footer last', () => {
    expect(html).toContain('mso-hide:all">Winter offer inside</div>')
    for (const label of UNSUBSCRIBE_LABELS) expect(html).toContain(`>${label}</a>`)
    expect(html.lastIndexOf('token=signed')).toBeGreaterThan(html.indexOf('Shop now'))
    expect(text.endsWith(`${UNSUBSCRIBE_TEXT}: ${UNSUB}`)).toBe(true)
  })

  it('has no unsubscribe footer without an unsubscribe link (service notification)', () => {
    const service = renderMailDocument(personal, { ...options, unsubUrl: null, accent: '#059669' })
    expect(service.html).not.toContain('Unsubscribe')
    expect(service.text).not.toContain(UNSUBSCRIBE_TEXT)
    expect(service.html).toContain('border-top:4px solid #059669')
  })

  it('plain text carries the whole content with resolved links', () => {
    expect(text).toContain('Hello Anna')
    expect(text).toContain('catalog (https://shop.test/lv/catalog)')
    expect(text).toContain('Winter banner\n\nhttps://partner.example/offer?a=1&b=2')
    expect(text).toContain('Shop now: https://shop.test/lv/sale')
    expect(text).not.toMatch(/<[a-z]/iu)
  })

  it('escapes every value from the document, personalisation included', () => {
    const hostile: MailDocument = { version: 1, preheader: '<p>pre</p>', blocks: [
      { id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'Hi {first_name}', link: '/q?a=1&b="2"' }] }] },
      { id: 'i', type: 'image', asset: SAMPLE_IMAGES[0], alt: '"><script>alert(1)</script>' },
      { id: 'b', type: 'button', label: '<b>Go</b>', link: '/go', align: 'left' },
    ] }
    const out = renderMailDocument(applyDocumentVars(hostile, { first_name: '<img src=x onerror=alert(1)>' }), options)
    expect(out.html).toContain('Hi &lt;img src=x onerror=alert(1)&gt;')
    expect(out.html).toContain('href="https://shop.test/q?a=1&amp;b=&quot;2&quot;"')
    expect(out.html).toContain('alt="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"')
    expect(out.html).toContain('&lt;b&gt;Go&lt;/b&gt;')
    expect(out.html).toContain('&lt;p&gt;pre&lt;/p&gt;')
    expect(out.html).not.toContain('<script')
    expect(out.html).not.toContain('<img src=x')
  })

  it('ignores an accent that is not a plain hex colour', () => {
    const out = renderMailDocument(personal, { ...options, accent: 'red;background:url(x)' })
    expect(out.html).not.toContain('red;background')
    expect(out.html).toContain('bgcolor="#4f46e5"')
  })

  it('respects common email client limits', () => {
    expectEmailSafe(html)
  })
})

describe('mailing samples (.eml without sending)', () => {
  it('builds HTML, plain text and a complete MIME message for every sample', async () => {
    const samples = await buildMailingSamples()
    expect(samples.map((sample) => sample.name)).toEqual(['marketing-document', 'marketing-legacy-body', 'notification-promo', 'notification-info'])
    for (const sample of samples) {
      expectEmailSafe(sample.html)
      const eml = sample.eml.toString('utf8')
      expect(eml).toMatch(/^Content-Type: multipart\/alternative/mu)
      expect(eml).toMatch(/^Content-Type: text\/plain; charset=utf-8/mu)
      expect(eml).toMatch(/^Content-Type: text\/html; charset=utf-8/mu)
      expect(eml).toContain('To: customer@example.test')
      expect(eml).toMatch(/^Subject: /mu)
    }
    const marketing = samples[0].eml.toString('utf8')
    expect(marketing).toMatch(/^List-Unsubscribe:\s+<https:\/\/shop\.example\.test\/api\/newsletter\/unsubscribe/mu)
    expect(samples[3].eml.toString('utf8')).not.toContain('List-Unsubscribe')
  })
})
