import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { blockerTexts, MailingBlockers } from './MailingBlockers'
import { audienceBlocker, mailingBlockers } from './mailing-blockers'
import { scheduleTimeState } from './scheduled/model'

vi.mock('@/lib/use-admin-locale', () => ({ useAdminLocale: () => ({ l: (ru: string) => ru }) }))

const codes = (input: Parameters<typeof mailingBlockers>[0]) => mailingBlockers(input).map(({ error }) => error)
const pick = (index: number) => (...labels: string[]) => labels[index]
const noImage = { error: 'invalid_document', path: 'blocks.2.asset', reason: 'invalid_asset' }
const future = scheduleTimeState({ localTime: '2026-12-24T17:00' }, Date.parse('2026-12-18T10:00:00Z'))

describe('audienceBlocker', () => {
  it('blocks until the count of the chosen audience is known and within the limit', () => {
    expect(audienceBlocker(false, { recipients: 5, overLimit: false })).toEqual({ error: 'audience_required' })
    expect(audienceBlocker(true, 'counting')).toEqual({ error: 'audience_counting' })
    expect(audienceBlocker(true, 'failed')).toEqual({ error: 'audience_failed' })
    expect(audienceBlocker(true, { recipients: 501, overLimit: true })).toEqual({ error: 'too_many_recipients' })
    expect(audienceBlocker(true, { recipients: 500, overLimit: false })).toBeNull()
  })

  it('lets a schedule, recounted at send time, wait for its first recipients', () => {
    const nobody = { recipients: 0, overLimit: false }
    expect(audienceBlocker(true, nobody)).toEqual({ error: 'no_recipients' })
    expect(audienceBlocker(true, nobody, true)).toBeNull()
    expect(audienceBlocker(true, { recipients: 0, overLimit: true }, true)).toEqual({ error: 'too_many_recipients' })
  })
})

describe('mailingBlockers', () => {
  it('names every reason in the order of the form', () => {
    expect(codes({ content: [{ error: 'subject_required' }, noImage], audience: { error: 'audience_required' }, confirmed: false, time: null }))
      .toEqual(['subject_required', 'invalid_document', 'audience_required', 'service_confirm', 'time_required'])
    expect(codes({ content: [], audience: { error: 'too_many_recipients' }, time: { error: 'time_in_past' } })).toEqual(['too_many_recipients', 'time_in_past'])
  })

  it('names what finishes by itself only when nothing needs the administrator, and blocks either way', () => {
    const audience = { error: 'audience_counting' }
    expect(codes({ content: [noImage], audience, uploading: true })).toEqual(['invalid_document'])
    expect(codes({ content: [], audience, uploading: true })).toEqual(['attachments_uploading', 'audience_counting'])
    expect(codes({ content: [], audience, time: future })).toEqual(['audience_counting'])
  })

  it('is empty once everything is in order, with a schedule or without', () => {
    expect(codes({ content: [], audience: null, time: future })).toEqual([])
    expect(codes({ content: [], audience: null })).toEqual([])
  })

  it.each([
    [0, ['Выберите изображение (блок 3).', 'Не удалось подсчитать получателей. Повторите подсчёт.', 'Укажите дату и время отправки.']],
    [1, ['Choose an image (block 3).', 'The recipients could not be counted. Count again.', 'Set the sending date and time.']],
    [2, ['Izvēlieties attēlu (3. bloks).', 'Neizdevās saskaitīt saņēmējus. Saskaitiet vēlreiz.', 'Norādiet nosūtīšanas datumu un laiku.']],
  ])('explains the reasons in locale %s without repeating a sentence', (index, expected) => {
    const blockers = mailingBlockers({ content: [noImage, noImage], audience: { error: 'audience_failed' }, time: null })
    expect(blockerTexts(blockers, pick(index))).toEqual(expected)
  })

  it('has its own text for every reason in every locale', () => {
    const errors = ['subject_required', 'body_required', 'audience_required', 'audience_counting', 'audience_failed', 'too_many_recipients', 'no_recipients',
      'service_confirm', 'attachments_uploading', 'time_required', 'time_in_past', 'nonexistent_local_time', 'offset_required', 'title_required', 'message_required']
    for (const index of [0, 1, 2]) {
      const texts = blockerTexts(errors.map((error) => ({ error })), pick(index))
      expect(new Set(texts).size).toBe(errors.length)
      expect(texts).not.toContain(blockerTexts([{ error: 'something_unknown' }], pick(index))[0])
    }
  })

  it('renders the reasons under the id the button points to, and keeps the container when empty', () => {
    const html = renderToStaticMarkup(createElement(MailingBlockers, { id: 'why', blockers: [noImage], title: 'Чтобы отправить:' }))
    expect(html).toMatch(/^<div id="why" aria-live="polite"/u)
    expect(html).toContain('<li>Выберите изображение (блок 3).</li>')
    expect(renderToStaticMarkup(createElement(MailingBlockers, { id: 'why', blockers: [], title: 'x' }))).toMatch(/^<div id="why"[^>]*><\/div>$/u)
  })
})

describe('scheduleTimeState', () => {
  const at = (iso: string) => Date.parse(iso)

  it('compares instants in Europe/Riga and refuses the present minute, as the server does', () => {
    expect(scheduleTimeState({ localTime: '' }, 0)).toBeNull()
    expect(scheduleTimeState({ localTime: '2026-12-24T17:00' }, at('2026-12-24T14:59:59Z'))).toMatchObject({ dueAt: new Date('2026-12-24T15:00:00Z') })
    expect(scheduleTimeState({ localTime: '2026-12-24T17:00' }, at('2026-12-24T15:00:00Z'))).toEqual({ error: 'time_in_past' })
    // Summer time: UTC+3.
    expect(scheduleTimeState({ localTime: '2027-07-01T12:00' }, at('2027-07-01T09:00:01Z'))).toEqual({ error: 'time_in_past' })
    expect(scheduleTimeState({ localTime: '2027-07-01T12:00' }, at('2027-07-01T08:59:00Z'))).toHaveProperty('dueAt')
  })

  it('tells the two occurrences of a repeated hour apart and keeps the other refusals', () => {
    const now = at('2027-10-31T01:00:00Z')
    expect(scheduleTimeState({ localTime: '2027-10-31T03:30', utcOffsetMinutes: 180 }, now)).toEqual({ error: 'time_in_past' })
    expect(scheduleTimeState({ localTime: '2027-10-31T03:30', utcOffsetMinutes: 120 }, now)).toHaveProperty('dueAt')
    expect(scheduleTimeState({ localTime: '2027-10-31T03:30' }, now)).toMatchObject({ error: 'offset_required' })
    expect(scheduleTimeState({ localTime: '2027-03-28T03:30' }, now)).toEqual({ error: 'nonexistent_local_time' })
  })
})
