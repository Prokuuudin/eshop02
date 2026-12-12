import { describe, expect, it } from 'vitest'
import { TEST_FOOTER_PATH, TEST_SUBJECT_PREFIX, buildTestLetter } from './test-letter'
import type { MailDocument } from './document'

const doc: MailDocument = {
  version: 1,
  preheader: 'For <{first_name}> {last_name} & {email}',
  blocks: [
    { id: 't1', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'Hello {first_name} {last_name} <{email}>' }] }] },
    { id: 'b1', type: 'button', label: 'Shop', link: '/lv/sale', align: 'center' },
  ],
}
const base = { subject: 'Offer for {first_name}', doc, siteUrl: 'https://shop.example.test', assetSrc: () => '' }

describe('test letter (stage 5c)', () => {
  it('marks the subject, uses synthetic data and an informational footer without a token', () => {
    const result = buildTestLetter({ ...base, type: 'promo' })
    if (!result.ok) throw new Error(result.error)
    const { subject, html, text } = result.letter
    expect(subject).toBe(`${TEST_SUBJECT_PREFIX}Offer for Anna`)
    expect(html).toContain('Hello Anna Test &lt;recipient@example.test&gt;')
    expect(html).toContain('For &lt;Anna&gt; Test &amp; recipient@example.test')
    expect(html).not.toContain('border-top:4px solid')
    expect(html).toContain(`https://shop.example.test${TEST_FOOTER_PATH}`)
    expect(html).toContain('https://shop.example.test/lv/sale')
    for (const output of [html, text]) {
      expect(output).not.toMatch(/token=|unsubscribe\?|\{first_name\}/u)
    }
    expect(text).toContain(`https://shop.example.test${TEST_FOOTER_PATH}`)
  })

  it('uses the account promotional accent and keeps the safe marketing footer', () => {
    const result = buildTestLetter({ ...base, type: 'promo', accountPromo: true })
    if (!result.ok) throw new Error(result.error)
    expect(result.letter.html).toContain('border-top:4px solid #7c3aed')
    expect(result.letter.html).toContain('bgcolor="#7c3aed"')
    expect(result.letter.html).toContain(TEST_FOOTER_PATH)
  })

  it('renders a service letter without an unsubscribe footer, with the accent of its type', () => {
    const result = buildTestLetter({ ...base, type: 'warning' })
    if (!result.ok) throw new Error(result.error)
    expect(result.letter.html).not.toContain(TEST_FOOTER_PATH)
    expect(result.letter.html).toContain('#d97706')
    expect(result.letter.subject.startsWith(TEST_SUBJECT_PREFIX)).toBe(true)
  })

  it('refuses a letter over the rendered size limit', () => {
    const paragraph = { type: 'paragraph' as const, children: [{ text: 'x'.repeat(4000) }] }
    const big: MailDocument = { version: 1, blocks: Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, type: 'text' as const, content: Array.from({ length: 20 }, () => paragraph) })) }
    expect(buildTestLetter({ ...base, doc: big, type: 'promo' })).toEqual({ ok: false, error: 'rendered_too_large' })
  })
})
