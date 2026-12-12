import { describe, expect, it } from 'vitest'
import {
  SAVED_MAIL_LIMITS, allowedDraftAccess, allowedTemplateKinds, draftAttachmentNames, draftContentFromTemplate, duplicateDraftContent,
  mailDraftAccess, mediaAssetNameFromPath, parseMailDraftContent, parseMailTemplateContent, scenarioOfTemplateKind,
  templateContentFromDraft, templateKindOfScenario, type MailDraftContent,
} from './saved-mail'
import { MAIL_LIMITS, parseMailDocument } from './document'

const BANNER = 'broadcast-banner-00000000-0000-4000-8000-000000000001.png'

/** What the editor holds right after «Новая рассылка» and adding an empty image and button block. */
const unfinishedDocument = () => ({
  version: 1,
  blocks: [
    { id: 'b1', type: 'text', content: [{ type: 'paragraph', children: [] }] },
    { id: 'b2', type: 'image', asset: '', alt: '' },
    { id: 'b3', type: 'button', label: '', link: '', align: 'center' },
    { id: 'b4', type: 'divider' },
  ],
})

const draft = (patch: Partial<Record<keyof MailDraftContent, unknown>> = {}) => ({
  version: 1,
  subject: '',
  document: unfinishedDocument(),
  type: 'promo',
  channel: 'both',
  audience: null,
  card: { title: '', message: '', link: '', image: '' },
  attachments: [],
  ...patch,
})

const caps = (canMarketingEmail: boolean, canNotify: boolean, canOpen = true) => ({ canOpen, canMarketingEmail, canNotify })

describe('parseMailDraftContent', () => {
  it('accepts an unfinished letter that the strict MailDocument schema refuses', () => {
    expect(parseMailDocument(unfinishedDocument()).ok).toBe(false)
    expect(parseMailDraftContent('marketing', draft())).toMatchObject({ ok: true })
  })

  it('accepts a complete marketing draft with a manual audience and card', () => {
    const result = parseMailDraftContent('marketing', draft({
      subject: 'Decembra piedāvājums',
      document: { version: 1, preheader: 'Īsi', blocks: [
        { id: 't', type: 'text', content: [{ type: 'heading', level: 2, children: [{ text: 'Sveiki, {first_name}', bold: true }] }] },
        { id: 'i', type: 'image', asset: BANNER, alt: 'Akcija', link: '/lv/sale' },
        { id: 'b', type: 'button', label: 'Skatīt', link: 'https://example.test/lv', align: 'left' },
      ] },
      audience: { kind: 'manual', emails: ['client@example.test'] },
      card: { title: 'Akcija', message: 'Teksts', link: '/lv/sale', image: BANNER },
    }))
    expect(result).toMatchObject({ ok: true })
  })

  it('keeps the structure strict: unknown keys, block types and raw HTML fields are refused', () => {
    expect(parseMailDraftContent('marketing', draft({ html: '<b>x</b>' } as never))).toMatchObject({ ok: false, error: 'invalid_content' })
    expect(parseMailDraftContent('marketing', draft({ document: { version: 1, blocks: [{ id: 'x', type: 'html', html: '<script>' }] } })))
      .toMatchObject({ ok: false, error: 'invalid_content', path: 'document.blocks.0.type' })
    expect(parseMailDraftContent('marketing', draft({ document: { version: 1, blocks: [{ id: 'x', type: 'divider', style: 'x' }] } })))
      .toMatchObject({ ok: false, error: 'invalid_content' })
  })

  it('enforces the letter limits on a draft too', () => {
    const blocks = Array.from({ length: MAIL_LIMITS.blocks + 1 }, (_, i) => ({ id: `d${i}`, type: 'divider' }))
    expect(parseMailDraftContent('marketing', draft({ document: { version: 1, blocks } })))
      .toMatchObject({ ok: false, path: 'document.blocks', reason: 'too_many' })
    const long = 'x'.repeat(MAIL_LIMITS.blockText + 1)
    expect(parseMailDraftContent('marketing', draft({ document: { version: 1, blocks: [{ id: 't', type: 'text', content: [{ type: 'paragraph', children: [{ text: long }] }] }] } })))
      .toMatchObject({ ok: false, reason: 'too_long' })
    expect(parseMailDraftContent('marketing', draft({ subject: 'x'.repeat(MAIL_LIMITS.subject + 1) })))
      .toMatchObject({ ok: false, path: 'subject', reason: 'too_long' })
    const images = Array.from({ length: MAIL_LIMITS.images + 1 }, (_, i) => ({ id: `i${i}`, type: 'image', asset: '', alt: '' }))
    expect(parseMailDraftContent('marketing', draft({ document: { version: 1, blocks: images } })))
      .toMatchObject({ ok: false, reason: 'too_many_images' })
    expect(parseMailDraftContent('marketing', draft({ document: { version: 1, blocks: [{ id: 'a', type: 'divider' }, { id: 'a', type: 'divider' }] } })))
      .toMatchObject({ ok: false, reason: 'duplicate_id' })
  })

  it('refuses control characters, a foreign image and too many recipients or attachments', () => {
    expect(parseMailDraftContent('marketing', draft({ subject: 'a\u0000b' }))).toMatchObject({ ok: false, reason: 'invalid_characters' })
    expect(parseMailDraftContent('marketing', draft({ card: { title: '', message: '', link: '', image: 'logo.png' } })))
      .toMatchObject({ ok: false, path: 'card.image', reason: 'invalid_asset' })
    const emails = Array.from({ length: SAVED_MAIL_LIMITS.recipients + 1 }, (_, i) => `c${i}@example.test`)
    expect(parseMailDraftContent('marketing', draft({ audience: { kind: 'manual', emails } }))).toMatchObject({ ok: false, path: 'audience.emails', reason: 'too_many' })
    const file = { path: '/api/media/1-a-file.pdf', name: 'file.pdf', size: 10, mimeType: 'application/pdf' }
    expect(parseMailDraftContent('marketing', draft({ attachments: [file, file, file, file] }))).toMatchObject({ ok: false, path: 'attachments', reason: 'too_many' })
    expect(parseMailDraftContent('marketing', draft({ attachments: [{ ...file, path: 'https://example.test/x.pdf' }] })))
      .toMatchObject({ ok: false, path: 'attachments.0.path', reason: 'invalid_path' })
  })

  it('refuses content over the size cap before parsing it', () => {
    const huge = draft({ card: { title: '', message: 'x'.repeat(SAVED_MAIL_LIMITS.contentBytes), link: '', image: '' } })
    expect(parseMailDraftContent('marketing', huge)).toEqual({ ok: false, error: 'content_too_large', max: SAVED_MAIL_LIMITS.contentBytes })
  })

  it('ties the type and the audience to the scenario', () => {
    expect(parseMailDraftContent('marketing', draft({ type: 'info' }))).toMatchObject({ ok: false, path: 'type', reason: 'scenario_mismatch' })
    expect(parseMailDraftContent('notification', draft())).toMatchObject({ ok: false, path: 'type', reason: 'scenario_mismatch' })
    expect(parseMailDraftContent('notification', draft({ type: 'warning', audience: { kind: 'marketing_all' } })))
      .toMatchObject({ ok: false, path: 'audience.kind', reason: 'scenario_mismatch' })
    expect(parseMailDraftContent('notification', draft({ type: 'warning', audience: { kind: 'accounts', userIds: ['u1'], filter: 'email' } })))
      .toMatchObject({ ok: true })
  })
})

describe('parseMailTemplateContent', () => {
  const template = (patch: Record<string, unknown> = {}) => ({
    version: 1, subject: 'S', document: unfinishedDocument(), type: 'promo', card: { title: '', message: '', link: '', image: '' }, ...patch,
  })

  it('holds content only: recipients, channel and attachments are refused', () => {
    expect(parseMailTemplateContent('marketing', template())).toMatchObject({ ok: true })
    expect(parseMailTemplateContent('marketing', template({ audience: null }))).toMatchObject({ ok: false })
    expect(parseMailTemplateContent('marketing', template({ attachments: [] }))).toMatchObject({ ok: false })
    expect(parseMailTemplateContent('marketing', template({ channel: 'both' }))).toMatchObject({ ok: false })
  })

  it('ties the type to the kind', () => {
    expect(parseMailTemplateContent('service', template())).toMatchObject({ ok: false, reason: 'kind_mismatch' })
    expect(parseMailTemplateContent('service', template({ type: 'success' }))).toMatchObject({ ok: true })
    expect(parseMailTemplateContent('marketing', template({ type: 'info' }))).toMatchObject({ ok: false, reason: 'kind_mismatch' })
  })
})

describe('access', () => {
  it('derives a draft access from scenario and audience', () => {
    expect(mailDraftAccess('marketing', null)).toBe('marketing_email')
    expect(mailDraftAccess('marketing', { kind: 'segment', segment: 'vip' })).toBe('marketing_email')
    expect(mailDraftAccess('marketing', { kind: 'manual', emails: [] })).toBe('marketing_email')
    expect(mailDraftAccess('marketing', { kind: 'accounts', userIds: [] })).toBe('notify')
    expect(mailDraftAccess('notification', null)).toBe('notify')
  })

  it('grants draft accesses and template kinds by the send permissions', () => {
    expect(allowedDraftAccess(caps(true, true))).toEqual(['marketing_email', 'notify'])
    expect(allowedDraftAccess(caps(true, false))).toEqual(['marketing_email'])
    expect(allowedDraftAccess(caps(false, false))).toEqual([])
    expect(allowedDraftAccess(caps(true, true, false))).toEqual([])
    expect(allowedTemplateKinds(caps(false, false))).toEqual(['marketing'])
    expect(allowedTemplateKinds(caps(true, true))).toEqual(['marketing', 'service'])
    expect(allowedTemplateKinds(caps(true, true, false))).toEqual([])
  })
})

describe('attachments', () => {
  it('reads MediaAsset names from raw and percent-encoded paths', () => {
    expect(mediaAssetNameFromPath('/api/media/1-a-offer.pdf')).toBe('1-a-offer.pdf')
    expect(mediaAssetNameFromPath(`/api/media/${encodeURIComponent('1-a-цены прайс.pdf')}`)).toBe('1-a-цены прайс.pdf')
    expect(mediaAssetNameFromPath('/api/media/a/b.pdf')).toBeNull()
    expect(mediaAssetNameFromPath('/api/media/%2e%2e%2fx')).toBeNull()
    expect(mediaAssetNameFromPath('/api/media/%E0%A4%A')).toBeNull()
    expect(mediaAssetNameFromPath('/uploads/x.pdf')).toBeNull()
  })

  it('lists each attachment name once', () => {
    const parsed = parseMailDraftContent('marketing', draft({ attachments: [
      { path: `/api/media/${encodeURIComponent('1-a-цены.pdf')}`, name: 'цены.pdf', size: 1, mimeType: 'application/pdf' },
      { path: '/api/media/1-a-цены.pdf', name: 'цены.pdf', size: 1, mimeType: 'application/pdf' },
    ] }))
    if (!parsed.ok) throw new Error('fixture must parse')
    expect(draftAttachmentNames(parsed.content)).toEqual(['1-a-цены.pdf'])
  })
})

describe('duplicateDraftContent (Д1)', () => {
  const parsed = parseMailDraftContent('marketing', draft({ subject: 'S', audience: { kind: 'manual', emails: ['client@example.test'] } }))
  if (!parsed.ok) throw new Error('fixture must parse')
  const content = parsed.content

  it.each(['partial', 'unknown', 'sending'] as const)('drops the recipients of a %s mailing', (status) => {
    const copy = duplicateDraftContent(content, status)
    expect(copy.audience).toBeNull()
    expect(copy.subject).toBe('S')
    expect(content.audience).not.toBeNull()
  })

  it.each(['draft', 'sent'] as const)('keeps the audience of a %s mailing as an independent copy', (status) => {
    const copy = duplicateDraftContent(content, status)
    expect(copy.audience).toEqual(content.audience)
    expect(copy.audience).not.toBe(content.audience)
  })
})

describe('templates and mailings (stage 4c)', () => {
  const parseOk = (input: unknown, scenario: 'marketing' | 'notification'): MailDraftContent => {
    const parsed = parseMailDraftContent(scenario, input)
    if (!parsed.ok) throw new Error(`${parsed.error} ${parsed.path}`)
    return parsed.content
  }
  const full = () => parseOk(draft({
    subject: 'Hello {first_name}',
    type: 'info',
    channel: 'email',
    audience: { kind: 'accounts', userIds: ['u1', 'u2'], filter: 'email' },
    card: { title: 'Card', message: 'Text', link: '/lv/catalog', image: BANNER },
    attachments: [{ path: '/api/media/file.pdf', name: 'file.pdf', size: 3, mimeType: 'application/pdf' }],
  }), 'notification')

  it('a template from a mailing keeps the content and drops recipients, channel and attachments', () => {
    const source = full()
    const template = templateContentFromDraft(source)
    expect(Object.keys(template).sort()).toEqual(['card', 'document', 'subject', 'type', 'version'])
    expect(template).toMatchObject({ subject: 'Hello {first_name}', type: 'info', card: { image: BANNER } })
    expect(parseMailTemplateContent('service', template).ok).toBe(true)
    // An independent copy: changing the mailing afterwards does not change the template.
    ;(source.document.blocks[0] as { id: string }).id = 'changed'
    source.card.title = 'Changed'
    expect(template.document.blocks[0]).toMatchObject({ id: 'b1' })
    expect(template.card.title).toBe('Card')
  })

  it('a mailing from a template has no audience and no attachments, and does not share objects', () => {
    const template = templateContentFromDraft(full())
    const content = draftContentFromTemplate(template)
    expect(content).toMatchObject({ audience: null, attachments: [], channel: 'both', subject: 'Hello {first_name}', type: 'info' })
    expect(parseMailDraftContent('notification', content).ok).toBe(true)
    template.card.title = 'Edited later'
    ;(template.document.blocks[0] as { id: string }).id = 'edited'
    expect(content.card.title).toBe('Card')
    expect(content.document.blocks[0]).toMatchObject({ id: 'b1' })
  })

  it('maps scenarios and template kinds both ways', () => {
    expect(templateKindOfScenario('marketing')).toBe('marketing')
    expect(templateKindOfScenario('notification')).toBe('service')
    expect(scenarioOfTemplateKind('marketing')).toBe('marketing')
    expect(scenarioOfTemplateKind('service')).toBe('notification')
  })
})

