import { describe, expect, it } from 'vitest'
import {
  MAIL_LIMITS, applyDocumentVars, documentHasText, documentImageAssets, documentPlainText, isMailLink,
  legacyBroadcastDocument, legacyNotificationDocument, mailDocumentProblems, parseMailDocument, type MailBlock, type MailDocument,
} from './document'
import { SAMPLE_IMAGES, SAMPLE_MARKETING_DOCUMENT } from './mail-samples'

const IMAGE = SAMPLE_IMAGES[0]
const IMAGE_2 = SAMPLE_IMAGES[1]
const FULL_DOCUMENT = SAMPLE_MARKETING_DOCUMENT

const text = (value: string, id = 't'): MailBlock => ({ id, type: 'text', content: [{ type: 'paragraph', children: [{ text: value }] }] })
const doc = (blocks: MailBlock[], extra: Record<string, unknown> = {}): unknown => ({ version: 1, blocks, ...extra })
const fail = (input: unknown) => {
  const result = parseMailDocument(input)
  if (result.ok) throw new Error('expected a validation error')
  return result
}

describe('mailDocumentProblems', () => {
  it('lists every problem, the first being the one parseMailDocument names', () => {
    const unfinished = doc([
      { id: 'i', type: 'image', asset: '', alt: '' }, text('x'.repeat(MAIL_LIMITS.blockText), 'long'),
      { id: 'b', type: 'button', label: ' ', link: 'http://example.com', align: 'left' },
    ])
    const problems = mailDocumentProblems(unfinished)
    expect(problems.map(({ path, reason }) => [path, reason])).toEqual([
      ['blocks.0.asset', 'invalid_asset'], ['blocks.2.label', 'required'], ['blocks.2.link', 'invalid_link'],
    ])
    expect(fail(unfinished)).toEqual({ ok: false, ...problems[0] })
    // Limits that span blocks are reported together with unfinished blocks.
    const images = Array.from({ length: MAIL_LIMITS.images + 1 }, (_, i): MailBlock => ({ id: `i${i}`, type: 'image', asset: i ? IMAGE : '', alt: '' }))
    expect(mailDocumentProblems(doc(images)).map(({ reason }) => reason)).toEqual(['invalid_asset', 'too_many_images'])
  })

  it('is empty for a valid document and stops at the size limit', () => {
    expect(mailDocumentProblems(FULL_DOCUMENT)).toEqual([])
    expect(mailDocumentProblems({ ...FULL_DOCUMENT, extra: 'x'.repeat(MAIL_LIMITS.documentBytes) })).toEqual([{ error: 'document_too_large', max: MAIL_LIMITS.documentBytes }])
  })
})

describe('parseMailDocument', () => {
  it('accepts a document with every block type', () => {
    const result = parseMailDocument(FULL_DOCUMENT)
    expect(result.ok).toBe(true)
  })

  it.each([
    ['unknown top-level key', { ...FULL_DOCUMENT, html: '<b>x</b>' }, ''],
    ['unknown block key', doc([{ ...text('x'), style: 'color:red' } as unknown as MailBlock]), 'blocks.0'],
    ['unknown inline key', doc([{ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'x', color: 'red' }] }] } as unknown as MailBlock]), 'blocks.0.content.0.children.0'],
    ['unknown block type (raw HTML)', doc([{ id: 'h', type: 'html', html: '<script>alert(1)</script>' } as unknown as MailBlock]), 'blocks.0.type'],
    ['wrong version', { ...FULL_DOCUMENT, version: 2 }, 'version'],
    ['no blocks', doc([]), 'blocks'],
    ['bold not literally true', doc([{ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'x', bold: 'yes' }] }] } as unknown as MailBlock]), 'blocks.0.content.0.children.0.bold'],
  ])('rejects %s', (_, input, path) => {
    const error = fail(input)
    expect(error.error).toBe('invalid_document')
    expect(error.path).toBe(path)
  })

  it('rejects duplicate block ids, foreign or malformed image names and an empty button label', () => {
    expect(fail(doc([text('a', 'x'), text('b', 'x')])).reason).toBe('duplicate_id')
    expect(fail(doc([{ id: 'i', type: 'image', asset: 'logo.png', alt: 'x' }])).reason).toBe('invalid_asset')
    expect(fail(doc([{ id: 'i', type: 'image', asset: '../broadcast-banner-x.png', alt: 'x' }])).reason).toBe('invalid_asset')
    expect(fail(doc([{ id: 'b', type: 'button', label: ' ', link: '/x', align: 'left' }])).path).toBe('blocks.0.label')
  })

  it('accepts an image without a description (decorative image)', () => {
    expect(parseMailDocument(doc([text('x'), { id: 'i', type: 'image', asset: IMAGE, alt: '' }])).ok).toBe(true)
  })

  it('refuses control characters instead of stripping them', () => {
    expect(fail(doc([text('a\u0000b')])).reason).toBe('invalid_characters')
    expect(parseMailDocument(doc([text('tab\tand\nline')])).ok).toBe(true)
  })

  describe('limits (owner-approved, never cut down)', () => {
    it('document size is checked first, on the JSON as received', () => {
      const big = doc(Array.from({ length: 20 }, (_, i) => text('x'.repeat(4000), `t${i}`)))
      expect(fail(big)).toMatchObject({ error: 'document_too_large', max: MAIL_LIMITS.documentBytes })
    })

    it.each([
      ['blocks', doc(Array.from({ length: 41 }, (_, i) => ({ id: `d${i}`, type: 'divider' as const })).concat([]) as MailBlock[]), 'too_many'],
      ['images', doc([text('x'), ...Array.from({ length: 11 }, (_, i) => ({ id: `i${i}`, type: 'image' as const, asset: IMAGE, alt: 'a' }))]), 'too_many_images'],
      ['buttons', doc([text('x'), ...Array.from({ length: 11 }, (_, i) => ({ id: `b${i}`, type: 'button' as const, label: 'Go', link: '/x', align: 'left' as const }))]), 'too_many_buttons'],
      ['text of one block', doc([text('x'.repeat(MAIL_LIMITS.blockText + 1))]), 'too_long'],
      ['text of the document', doc(Array.from({ length: 5 }, (_, i) => text('x'.repeat(4001), `t${i}`))), 'too_long'],
      ['heading', doc([{ id: 't', type: 'text', content: [{ type: 'heading', level: 2, children: [{ text: 'x'.repeat(MAIL_LIMITS.heading + 1) }] }] }]), 'too_long'],
      ['list item', doc([{ id: 't', type: 'text', content: [{ type: 'list', ordered: false, items: [[{ text: 'x'.repeat(MAIL_LIMITS.listItem + 1) }]] }] }]), 'too_long'],
      ['list items', doc([{ id: 't', type: 'text', content: [{ type: 'list', ordered: false, items: Array.from({ length: MAIL_LIMITS.listItems + 1 }, () => [{ text: 'x' }]) }] }]), 'too_many'],
      ['preheader', doc([text('x')], { preheader: 'p'.repeat(MAIL_LIMITS.preheader + 1) }), 'too_long'],
      ['alt', doc([{ id: 'i', type: 'image', asset: IMAGE, alt: 'a'.repeat(MAIL_LIMITS.alt + 1) }]), 'too_long'],
      ['button label', doc([{ id: 'b', type: 'button', label: 'l'.repeat(MAIL_LIMITS.buttonLabel + 1), link: '/x', align: 'left' }]), 'too_long'],
    ])('rejects too many / too long: %s', (_, input, reason) => {
      const error = fail(input)
      expect(error.error).toBe('invalid_document')
      expect(error.reason).toBe(reason)
    })

    it('accepts content exactly at the limits', () => {
      const atLimit = doc([
        ...Array.from({ length: 4 }, (_, i) => text('x'.repeat(MAIL_LIMITS.blockText), `t${i}`)),
        ...Array.from({ length: 10 }, (_, i) => ({ id: `i${i}`, type: 'image' as const, asset: IMAGE, alt: 'a'.repeat(MAIL_LIMITS.alt) })),
      ], { preheader: 'p'.repeat(MAIL_LIMITS.preheader) })
      expect(parseMailDocument(atLimit).ok).toBe(true)
    })
  })
})

describe('isMailLink', () => {
  it.each(['/lv/catalog', '/lv/catalog?brand=a&b=1#top', 'https://shop.test/x', 'https://partner.example/offer?a=1'])('accepts %s', (value) => {
    expect(isMailLink(value)).toBe(true)
  })

  it.each([
    'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<b>x</b>', 'http://shop.test', '//evil.example',
    'mailto:a@b.lv', 'https://user:pass@shop.test', 'https://user@shop.test', 'https://', 'lv/catalog', '/a b', '/a\\b',
    '/x\u0000', `https://shop.test/${'x'.repeat(MAIL_LIMITS.link)}`, '',
  ])('rejects %s', (value) => {
    expect(isMailLink(value)).toBe(false)
  })

  it('applies to inline links, images and buttons', () => {
    expect(fail(doc([{ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'x', link: 'javascript:alert(1)' }] }] }])).reason).toBe('invalid_link')
    expect(fail(doc([{ id: 'i', type: 'image', asset: IMAGE, alt: 'a', link: 'http://x.test' }])).reason).toBe('invalid_link')
    expect(fail(doc([{ id: 'b', type: 'button', label: 'Go', link: 'data:,x', align: 'left' }])).reason).toBe('invalid_link')
  })
})

describe('document helpers', () => {
  it('builds plain text from every block, links resolved by the caller', () => {
    const plain = documentPlainText(FULL_DOCUMENT, (link) => (link.startsWith('/') ? `https://shop.test${link}` : link))
    expect(plain).toContain('Hello {first_name}')
    expect(plain).toContain('Plain, bold and italic, underlined — catalog (https://shop.test/lv/catalog).')
    expect(plain).toContain('- First\n- Second')
    expect(plain).toContain('1. One\n2. Two')
    expect(plain).toContain('Winter banner\n\nhttps://partner.example/offer?a=1&b=2')
    expect(plain).toContain('----------')
    expect(plain).toContain('Line 1\nLine 2')
    expect(plain).toContain('Shop now: https://shop.test/lv/sale')
  })

  it('knows whether the letter says anything and which images it uses', () => {
    expect(documentHasText(FULL_DOCUMENT)).toBe(true)
    expect(documentHasText({ version: 1, blocks: [{ id: 'i', type: 'image', asset: IMAGE, alt: 'a' }, { id: 'd', type: 'divider' }] })).toBe(false)
    expect(documentImageAssets(FULL_DOCUMENT)).toEqual([IMAGE, IMAGE_2])
  })

  it('personalises text only — never links, button labels or alt texts', () => {
    const source: MailDocument = { version: 1, blocks: [
      { id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'Hi {first_name} <b>', link: '/x/{email}' }] }] },
      { id: 'b', type: 'button', label: 'For {first_name}', link: '/y', align: 'left' },
      { id: 'i', type: 'image', asset: IMAGE, alt: 'Alt {last_name}' },
    ] }
    const result = applyDocumentVars(source, { first_name: '<Anna>', email: 'a@b.lv', last_name: 'One' })
    const [t, b, i] = result.blocks
    expect(t.type === 'text' && t.content[0].type === 'paragraph' && t.content[0].children[0]).toEqual({ text: 'Hi <Anna> <b>', link: '/x/{email}' })
    expect(b.type === 'button' && b.label).toBe('For {first_name}')
    expect(i.type === 'image' && i.alt).toBe('Alt {last_name}')
    expect(source.blocks[0]).toEqual({ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'Hi {first_name} <b>', link: '/x/{email}' }] }] })
  })
})

describe('old request forms as documents (content preserved)', () => {
  it('a broadcast body keeps its words and line breaks; paragraphs at blank lines; banner after the text', () => {
    const converted = legacyBroadcastDocument('Hello <b>Anna</b>\nLine 2\n\nSecond paragraph', { asset: IMAGE, alt: 'Banner', link: '' })
    expect(converted.blocks).toEqual([
      { id: 'text', type: 'text', content: [
        { type: 'paragraph', children: [{ text: 'Hello <b>Anna</b>\nLine 2' }] },
        { type: 'paragraph', children: [{ text: 'Second paragraph' }] },
      ] },
      { id: 'banner', type: 'image', asset: IMAGE, alt: 'Banner' },
    ])
    expect(documentPlainText(converted)).toBe('Hello <b>Anna</b>\nLine 2\n\nSecond paragraph\n\nBanner')
    expect(parseMailDocument(converted).ok).toBe(true)
  })

  it('a notification keeps title, message and link (as a button)', () => {
    const converted = legacyNotificationDocument('Title', 'Message', '/lv/orders', 'Открыть / Open / Atvērt')
    expect(documentPlainText(converted)).toBe('Title\n\nMessage\n\nОткрыть / Open / Atvērt: /lv/orders')
    expect(parseMailDocument(converted).ok).toBe(true)
    expect(legacyNotificationDocument('T', 'M', null, 'Open').blocks).toHaveLength(1)
  })
})

describe('accountMailVars', () => {
  it('splits the account name like the broadcast audience: first word, then the rest', async () => {
    const { accountMailVars } = await import('./document')
    expect(accountMailVars('  Anna   Maria Ozola ', 'a@b.lv')).toEqual({ first_name: 'Anna', last_name: 'Maria Ozola', email: 'a@b.lv' })
    expect(accountMailVars('Anna', 'a@b.lv')).toEqual({ first_name: 'Anna', last_name: '', email: 'a@b.lv' })
    expect(accountMailVars(null, 'a@b.lv')).toEqual({ first_name: '', last_name: '', email: 'a@b.lv' })
  })
})
