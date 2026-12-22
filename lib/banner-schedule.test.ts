import { describe, expect, it } from 'vitest'
import {
  bannerScheduleStatus, isBannerLive, isValidBannerSchedule, parseBannerSchedules,
  resolveBannerScheduleInput, resolveBannerScheduleItem,
} from '@/lib/banner-schedule'

const START = '2026-12-24T08:00:00.000Z'
const END = '2026-12-31T22:00:00.000Z'
const at = (iso: string) => new Date(iso)
const banner = (startsAt: string | null, endsAt: string | null, active = true) => ({ active, startsAt, endsAt })

describe('banner schedule status', () => {
  it('starts inclusively at the start instant and ends exclusively at the end instant', () => {
    const period = banner(START, END)
    expect(bannerScheduleStatus(period, at('2026-12-24T07:59:59.999Z'))).toBe('scheduled')
    expect(bannerScheduleStatus(period, at(START))).toBe('active')
    expect(bannerScheduleStatus(period, at('2026-12-31T21:59:59.999Z'))).toBe('active')
    expect(bannerScheduleStatus(period, at(END))).toBe('completed')
  })

  it('treats a banner without a period as permanently active, as before scheduling', () => {
    expect(bannerScheduleStatus({ active: true }, at('2000-01-01T00:00:00Z'))).toBe('active')
    expect(bannerScheduleStatus(banner(null, null), at('2099-01-01T00:00:00Z'))).toBe('active')
  })

  it('supports a period open at either end', () => {
    expect(bannerScheduleStatus(banner(START, null), at('2026-12-24T07:59:00Z'))).toBe('scheduled')
    expect(bannerScheduleStatus(banner(START, null), at('2099-01-01T00:00:00Z'))).toBe('active')
    expect(bannerScheduleStatus(banner(null, END), at('2000-01-01T00:00:00Z'))).toBe('active')
    expect(bannerScheduleStatus(banner(null, END), at(END))).toBe('completed')
  })

  it('lets the manual switch win over every period state', () => {
    for (const now of ['2026-12-01T00:00:00Z', '2026-12-25T00:00:00Z', '2027-01-05T00:00:00Z']) {
      expect(bannerScheduleStatus(banner(START, END, false), at(now))).toBe('disabled')
      expect(isBannerLive(banner(START, END, false), at(now))).toBe(false)
    }
    expect(bannerScheduleStatus(banner(null, null, false), at(START))).toBe('disabled')
  })

  it('keeps a banner with an unreadable stored bound off the site', () => {
    expect(bannerScheduleStatus(banner('not-a-date', null), at(START))).toBe('scheduled')
    expect(bannerScheduleStatus(banner(null, 'not-a-date'), at(START))).toBe('completed')
    expect(isBannerLive(banner('not-a-date', 'not-a-date'), at(START))).toBe(false)
  })

  it('accepts open and one-sided periods and rejects an empty, reversed or unreadable one', () => {
    expect(isValidBannerSchedule({ startsAt: null, endsAt: null })).toBe(true)
    expect(isValidBannerSchedule({ startsAt: START, endsAt: null })).toBe(true)
    expect(isValidBannerSchedule({ startsAt: null, endsAt: END })).toBe(true)
    expect(isValidBannerSchedule({ startsAt: START, endsAt: END })).toBe(true)
    expect(isValidBannerSchedule({ startsAt: START, endsAt: START })).toBe(false)
    expect(isValidBannerSchedule({ startsAt: END, endsAt: START })).toBe(false)
    expect(isValidBannerSchedule({ startsAt: 'x', endsAt: null })).toBe(false)
  })

  it('reads the stored map defensively', () => {
    expect(parseBannerSchedules(null)).toEqual({})
    expect(parseBannerSchedules([1])).toEqual({})
    expect(parseBannerSchedules({ a: { startsAt: START, endsAt: 5 }, b: 'x', c: { endsAt: END } })).toEqual({
      a: { startsAt: START, endsAt: null }, c: { startsAt: null, endsAt: END },
    })
  })
})

describe('banner schedule input in Europe/Riga', () => {
  it('converts winter and summer local times to UTC', () => {
    expect(resolveBannerScheduleInput({ startsAt: { localTime: '2026-12-24T10:00' }, endsAt: { localTime: '2027-07-01T10:00' } }))
      .toEqual({ ok: true, changes: { startsAt: '2026-12-24T08:00:00.000Z', endsAt: '2027-07-01T07:00:00.000Z' } })
  })

  it('leaves absent sides unchanged and clears a side given as null', () => {
    expect(resolveBannerScheduleInput({ title: 'x' })).toEqual({ ok: true, changes: {} })
    expect(resolveBannerScheduleInput({ endsAt: null })).toEqual({ ok: true, changes: { endsAt: null } })
  })

  it('rejects a local time skipped by the spring clock change', () => {
    // 28.03.2027 Riga clocks jump from 03:00 to 04:00.
    expect(resolveBannerScheduleInput({ startsAt: { localTime: '2027-03-28T03:30' } })).toEqual({
      ok: false, error: 'invalid_schedule_time', field: 'startsAt', reason: 'nonexistent_local_time',
    })
    expect(resolveBannerScheduleInput({ startsAt: { localTime: '2027-03-28T04:00' } }))
      .toEqual({ ok: true, changes: { startsAt: '2027-03-28T01:00:00.000Z' } })
  })

  it('asks which occurrence of an hour repeated by the autumn clock change is meant', () => {
    // 25.10.2026 Riga clocks go back from 04:00 to 03:00.
    expect(resolveBannerScheduleInput({ endsAt: { localTime: '2026-10-25T03:30' } })).toEqual({
      ok: false, error: 'invalid_schedule_time', field: 'endsAt', reason: 'offset_required', offsets: [180, 120],
    })
    expect(resolveBannerScheduleInput({ endsAt: { localTime: '2026-10-25T03:30', utcOffsetMinutes: 180 } }))
      .toEqual({ ok: true, changes: { endsAt: '2026-10-25T00:30:00.000Z' } })
    expect(resolveBannerScheduleInput({ endsAt: { localTime: '2026-10-25T03:30', utcOffsetMinutes: 120 } }))
      .toEqual({ ok: true, changes: { endsAt: '2026-10-25T01:30:00.000Z' } })
    expect(resolveBannerScheduleInput({ endsAt: { localTime: '2026-10-25T03:30', utcOffsetMinutes: 60 } }))
      .toMatchObject({ ok: false, field: 'endsAt', reason: 'invalid_offset' })
  })

  it('rejects malformed and impossible dates, and raw instants that bypass the Riga conversion', () => {
    expect(resolveBannerScheduleInput({ startsAt: { localTime: '2026-02-30T10:00' } }))
      .toMatchObject({ ok: false, field: 'startsAt', reason: 'invalid_local_time' })
    for (const value of [START, '', 0, { localTime: '2026-12-24 10:00' }, { localTime: '2026-12-24T10:00', extra: 1 }]) {
      expect(resolveBannerScheduleInput({ startsAt: value })).toMatchObject({ ok: false, field: 'startsAt', reason: 'invalid_input' })
    }
  })

  it('replaces the item sides with UTC instants and passes other fields and non-objects through', () => {
    expect(resolveBannerScheduleItem({ active: false, startsAt: { localTime: '2026-12-24T10:00' } }))
      .toEqual({ ok: true, item: { active: false, startsAt: '2026-12-24T08:00:00.000Z' } })
    expect(resolveBannerScheduleItem({ order: 2 })).toEqual({ ok: true, item: { order: 2 } })
    expect(resolveBannerScheduleItem(undefined)).toEqual({ ok: true, item: undefined })
  })
})
