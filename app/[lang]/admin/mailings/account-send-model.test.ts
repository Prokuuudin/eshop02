import { describe, expect, it } from 'vitest'
import type { MailDocument } from '@/lib/mailings/document'
import {
  accountCardProblems, contentProblems,
  accountSendBody, cardFromLetter, emptyAccountCard, hasMailVariables, letterImages, letterPlainText,
  stripMailVariables, type AccountCard,
} from './account-send-model'

const IMG_A = 'broadcast-banner-0a1b2c3d-1111-2222-3333-444455556666.png'
const IMG_B = 'broadcast-banner-0a1b2c3d-1111-2222-3333-777788889999.jpg'

const doc: MailDocument = {
  version: 1,
  blocks: [
    { id: 'img1', type: 'image', asset: IMG_A, alt: 'Banner', link: 'https://example.com/promo' },
    { id: 't1', type: 'text', content: [
      { type: 'heading', level: 2, children: [{ text: 'Hello, ' }, { text: '{first_name}', bold: true }, { text: '!' }] },
      { type: 'paragraph', children: [{ text: 'New ' }, { text: 'colours', link: '/lv/catalog?brand=x' }, { text: ' are here.' }] },
      { type: 'list', ordered: false, items: [[{ text: 'one' }], [{ text: 'two' }]] },
    ] },
    { id: 'img2', type: 'image', asset: IMG_B, alt: 'Second' },
    { id: 'img3', type: 'image', asset: IMG_A, alt: 'Again' },
    { id: 'btn', type: 'button', label: 'Shop', link: '/lv/sale', align: 'center' },
    { id: 'd', type: 'divider' },
  ],
}

const card: AccountCard = { title: 'Sale', message: 'Up to 30% off', link: '/lv/sale', image: IMG_A }

describe('stripMailVariables / hasMailVariables', () => {
  it('removes the variables and the punctuation they leave', () => {
    expect(stripMailVariables('Hello, {first_name}! Offer for {email}')).toBe('Hello! Offer for')
    expect(stripMailVariables('{first_name}, new colours\n{last_name}  arrived')).toBe('new colours\narrived')
    expect(stripMailVariables('Plain {unknown} text')).toBe('Plain {unknown} text')
  })

  it('drops a comma the removed variable leaves at the end of a line (defect after 3c)', () => {
    expect(stripMailVariables('Jaunumi 3c, {first_name}')).toBe('Jaunumi 3c')
    expect(stripMailVariables('Sveiki, {first_name},\nakcija')).toBe('Sveiki\nakcija')
    expect(stripMailVariables('Sveiki, {first_name}, akcija')).toBe('Sveiki, akcija')
    expect(stripMailVariables('1, 2, 3')).toBe('1, 2, 3')
  })

  it('detects only the personalisation variables', () => {
    expect(hasMailVariables('Hi {first_name}')).toBe(true)
    expect(hasMailVariables('Hi {last_name}')).toBe(true)
    expect(hasMailVariables('Hi {email}')).toBe(true)
    expect(hasMailVariables('Hi {name} {first_name')).toBe(false)
    // The global pattern is not stateful between calls.
    expect([hasMailVariables('{email}'), hasMailVariables('{email}')]).toEqual([true, true])
  })
})

describe('cardFromLetter', () => {
  it('takes the subject, plain text, first shop link and first image', () => {
    expect(cardFromLetter('Hi {first_name}, spring sale', doc)).toEqual({
      title: 'Hi, spring sale',
      message: 'Hello!\n\nNew colours are here.\n\n- one\n- two',
      link: '/lv/sale',
      image: IMG_A,
    })
  })

  it('falls back to a shop link in the text and leaves external links out', () => {
    const noButton: MailDocument = { ...doc, blocks: doc.blocks.filter((b) => b.type !== 'button') }
    expect(cardFromLetter('S', noButton).link).toBe('/lv/catalog?brand=x')
    const external: MailDocument = { version: 1, blocks: [
      { id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: 'x', link: 'https://example.com/' }] }] },
      { id: 'b', type: 'button', label: 'Go', link: 'https://example.com/', align: 'left' },
    ] }
    expect(cardFromLetter('S', external)).toMatchObject({ link: '', image: '' })
  })

  it('lists each uploaded letter image once and plain text without links', () => {
    expect(letterImages(doc)).toEqual([{ asset: IMG_A, alt: 'Banner' }, { asset: IMG_B, alt: 'Second' }])
    expect(letterImages({ version: 1, blocks: [{ id: 'i', type: 'image', asset: 'other.png', alt: 'x' }] })).toEqual([])
    expect(letterPlainText(doc)).not.toContain('/lv/catalog')
  })
})

describe('accountCardProblems', () => {
  it('accepts a complete card and requires title and text', () => {
    expect(accountCardProblems(card)).toEqual([])
    expect(accountCardProblems({ ...card, link: '', image: '' })).toEqual([])
    expect(accountCardProblems(emptyAccountCard())).toEqual([{ error: 'title_required' }, { error: 'message_required' }])
    expect(accountCardProblems({ ...card, message: '  ' })).toEqual([{ error: 'message_required' }])
  })

  it('refuses over-long text, variables, external links and foreign images', () => {
    expect(accountCardProblems({ ...card, title: 'x'.repeat(151) })).toEqual([{ error: 'title_too_long', max: 150 }])
    expect(accountCardProblems({ ...card, message: 'x'.repeat(5001) })).toEqual([{ error: 'message_too_long', max: 5000 }])
    expect(accountCardProblems({ ...card, message: 'Hi {first_name}' })).toEqual([{ error: 'card_variables' }])
    expect(accountCardProblems({ ...card, link: 'https://example.com/' })).toEqual([{ error: 'invalid_link' }])
    expect(accountCardProblems({ ...card, link: '//evil.example/' })).toEqual([{ error: 'invalid_link' }])
    expect(accountCardProblems({ ...card, image: 'logo.png' })).toEqual([{ error: 'invalid_app_image' }])
  })
})

describe('contentProblems', () => {
  const letter = [{ error: 'subject_required' }]

  it('checks only what the channel sends', () => {
    const empty = emptyAccountCard()
    expect(contentProblems({ channel: 'both', letter, card: empty }).map(({ error }) => error)).toEqual(['subject_required', 'title_required', 'message_required'])
    expect(contentProblems({ channel: 'app', letter, card })).toEqual([])
    expect(contentProblems({ channel: 'email', letter: [], card: empty })).toEqual([])
    expect(contentProblems({ channel: 'email', letter: [], card: empty, attachments: 4 })).toEqual([{ error: 'invalid_attachments', max: 3 }])
  })

  it('keeps the variables rule to the immediate send, as before', () => {
    const named = { ...card, message: 'Hi {first_name}' }
    expect(contentProblems({ channel: 'app', letter: [], card: named })).toEqual([{ error: 'card_variables' }])
    expect(contentProblems({ channel: 'app', letter: [], card: named, scheduled: true })).toEqual([])
  })
})

describe('accountSendBody', () => {
  const input = { userIds: ['u1', 'u2'], type: 'promo' as const, subject: ' Hi {first_name} ', doc, card: { ...card, title: ' Sale ' }, attachments: [{ path: '/api/media/a.pdf', name: 'a.pdf', size: 10, mimeType: 'application/pdf' }] }

  it('sends the letter and the card for both channels', () => {
    expect(accountSendBody({ ...input, channel: 'both' })).toEqual({
      userIds: ['u1', 'u2'], type: 'promo', channel: 'both', title: 'Sale',
      email: { subject: 'Hi {first_name}', content: doc },
      app: { title: 'Sale', message: 'Up to 30% off', link: '/lv/sale', image: IMG_A },
      attachments: [{ path: '/api/media/a.pdf', name: 'a.pdf' }],
    })
  })

  it('leaves out the card for email only and the letter for the account only', () => {
    const email = accountSendBody({ ...input, channel: 'email' })
    expect(email).toMatchObject({ title: 'Hi {first_name}', email: { subject: 'Hi {first_name}' } })
    expect(email).not.toHaveProperty('app')
    const app = accountSendBody({ ...input, channel: 'app', card: { ...card, link: ' ', image: '' } })
    expect(app).toMatchObject({ title: 'Sale', app: { title: 'Sale', message: 'Up to 30% off' } })
    expect(app).not.toHaveProperty('email')
    expect(app.app).toEqual({ title: 'Sale', message: 'Up to 30% off' })
  })
})
