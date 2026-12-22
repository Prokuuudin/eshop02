import { describe, expect, it } from 'vitest'
import {
  bannerPeriodText, bannerStatusLabel, formStatus, formatRigaTime, nextScheduleChange, resolveScheduleForm,
  scheduleErrorFromResponse, scheduleInput, scheduleProblemText, scheduleTimeFromInstant,
} from './banner-schedule-form'
import { EMPTY_BANNER } from './banner-model'

const ru = (text: string) => text
const en = (_ru: string, text: string) => text
const lv = (_ru: string, _en: string, text: string) => text
const empty = { localTime: '' }

describe('banner period form', () => {
  it('starts empty, so a new banner has no limits', () => {
    expect(EMPTY_BANNER.startsAt).toEqual(empty)
    expect(EMPTY_BANNER.endsAt).toEqual(empty)
    expect(resolveScheduleForm(EMPTY_BANNER)).toEqual({ ok: true, startsAt: null, endsAt: null })
    expect(scheduleInput(empty)).toBeNull()
  })

  it('round-trips stored instants through Riga time in winter, summer and a repeated hour', () => {
    expect(scheduleTimeFromInstant('2026-12-24T08:00:00.000Z')).toEqual({ localTime: '2026-12-24T10:00', utcOffsetMinutes: 120 })
    expect(scheduleTimeFromInstant('2027-07-01T07:00:00.000Z')).toEqual({ localTime: '2027-07-01T10:00', utcOffsetMinutes: 180 })
    // 25.10.2026 03:30 happens twice in Riga; the offset keeps the saved one.
    const second = scheduleTimeFromInstant('2026-10-25T01:30:00.000Z')
    expect(second).toEqual({ localTime: '2026-10-25T03:30', utcOffsetMinutes: 120 })
    expect(resolveScheduleForm({ startsAt: second, endsAt: empty })).toEqual({ ok: true, startsAt: '2026-10-25T01:30:00.000Z', endsAt: null })
    expect(scheduleTimeFromInstant(null)).toEqual(empty)
    expect(scheduleTimeFromInstant('broken')).toEqual(empty)
  })

  it('sends only the local time, plus the offset when one was chosen', () => {
    expect(scheduleInput({ localTime: '2026-12-24T10:00' })).toEqual({ localTime: '2026-12-24T10:00' })
    expect(scheduleInput({ localTime: '2026-10-25T03:30', utcOffsetMinutes: 180 })).toEqual({ localTime: '2026-10-25T03:30', utcOffsetMinutes: 180 })
  })

  it('reports clock-change and range problems before saving', () => {
    expect(resolveScheduleForm({ startsAt: { localTime: '2027-03-28T03:30' }, endsAt: empty }))
      .toEqual({ ok: false, field: 'startsAt', problem: 'nonexistent_local_time' })
    expect(resolveScheduleForm({ startsAt: empty, endsAt: { localTime: '2026-10-25T03:30' } }))
      .toEqual({ ok: false, field: 'endsAt', problem: 'offset_required' })
    expect(resolveScheduleForm({ startsAt: { localTime: '2026-12-24T10:00' }, endsAt: { localTime: '2026-12-24T10:00' } }))
      .toEqual({ ok: false, field: 'endsAt', problem: 'invalid_schedule_range' })
    expect(resolveScheduleForm({ startsAt: { localTime: '2026-12-24T10:00' }, endsAt: { localTime: '2026-12-24T10:01' } }).ok).toBe(true)
  })

  it('previews the status a save would give, with the manual switch first', () => {
    const now = new Date('2026-12-24T08:00:00.000Z')
    expect(formStatus(true, { startsAt: { localTime: '2026-12-24T10:00' }, endsAt: empty }, now)).toBe('active')
    expect(formStatus(true, { startsAt: { localTime: '2026-12-24T10:01' }, endsAt: empty }, now)).toBe('scheduled')
    expect(formStatus(true, { startsAt: empty, endsAt: { localTime: '2026-12-24T10:00' } }, now)).toBe('completed')
    expect(formStatus(false, { startsAt: empty, endsAt: empty }, now)).toBe('disabled')
    expect(formStatus(true, { startsAt: { localTime: '2027-03-28T03:30' }, endsAt: empty }, now)).toBeNull()
  })

  it('finds the next start or end of switched-on banners', () => {
    const now = Date.parse('2026-12-24T08:00:00.000Z')
    expect(nextScheduleChange([
      { active: true, startsAt: '2026-12-20T00:00:00.000Z', endsAt: '2026-12-31T22:00:00.000Z' },
      { active: true, startsAt: '2026-12-25T08:00:00.000Z', endsAt: null },
      { active: false, startsAt: '2026-12-24T09:00:00.000Z', endsAt: null },
      { active: true, startsAt: '2026-12-24T08:00:00.000Z', endsAt: null },
    ], now)).toBe(Date.parse('2026-12-25T08:00:00.000Z'))
    expect(nextScheduleChange([{ active: true, startsAt: null, endsAt: null }], now)).toBeNull()
  })
})

describe('banner period texts', () => {
  it('names every status in RU, EN and LV', () => {
    expect((['active', 'scheduled', 'completed', 'disabled'] as const).map((status) => [
      bannerStatusLabel(status, ru), bannerStatusLabel(status, en), bannerStatusLabel(status, lv),
    ])).toEqual([
      ['Активен', 'Active', 'Aktīvs'], ['Запланирован', 'Scheduled', 'Ieplānots'],
      ['Завершён', 'Completed', 'Pabeigts'], ['Отключён', 'Disabled', 'Atspējots'],
    ])
  })

  it('shows the period in Riga time, including open ends, and nothing for an unlimited banner', () => {
    expect(formatRigaTime('2026-12-24T08:00:00.000Z')).toBe('24.12.2026 10:00')
    expect(bannerPeriodText({ startsAt: '2026-12-24T08:00:00.000Z', endsAt: '2026-12-31T21:59:00.000Z' }, ru))
      .toBe('Показ: с 24.12.2026 10:00 — до 31.12.2026 23:59 (время Риги)')
    expect(bannerPeriodText({ startsAt: null, endsAt: '2027-07-01T07:00:00.000Z' }, en)).toBe('Display: now — until 01.07.2027 10:00 (Riga time)')
    expect(bannerPeriodText({ startsAt: '2026-12-24T08:00:00.000Z', endsAt: null }, lv)).toBe('Rādīšana: no 24.12.2026 10:00 — bez beigām (Rīgas laiks)')
    expect(bannerPeriodText({ startsAt: null, endsAt: null }, ru)).toBeNull()
  })

  it('turns server schedule errors into field messages and leaves other errors to the generic text', () => {
    expect(scheduleErrorFromResponse({ error: 'invalid_schedule_time', field: 'endsAt', reason: 'nonexistent_local_time' }, en))
      .toBe('Display end: ' + scheduleProblemText('nonexistent_local_time', en))
    expect(scheduleErrorFromResponse({ error: 'invalid_schedule_range' }, lv)).toBe('Rādīšanas beigām jābūt vēlākām par sākumu.')
    expect(scheduleErrorFromResponse({ error: 'failed_to_update' }, ru)).toBeNull()
    expect(scheduleErrorFromResponse(null, ru)).toBeNull()
  })
})
