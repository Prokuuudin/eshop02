import { describe, expect, it } from 'vitest'
import { resolveScheduleTime } from './scheduled-time'

describe('Europe/Riga scheduled time', () => {
  it('resolves an ordinary winter time to UTC', () => {
    expect(resolveScheduleTime({ localTime: '2027-01-15T12:30' })).toMatchObject({
      dueAt: new Date('2027-01-15T10:30:00Z'), utcOffsetMinutes: 120, timeZone: 'Europe/Riga',
    })
  })

  it('rejects gaps and invalid local dates', () => {
    expect(resolveScheduleTime({ localTime: '2027-03-28T03:30', utcOffsetMinutes: 120 })).toEqual({ error: 'nonexistent_local_time' })
    expect(resolveScheduleTime({ localTime: '2027-02-29T12:00' })).toEqual({ error: 'invalid_local_time' })
  })

  it('requires explicit offset for the repeated hour and preserves both instants', () => {
    const localTime = '2027-10-31T03:30'
    expect(resolveScheduleTime({ localTime })).toEqual({ error: 'offset_required', offsets: [180, 120] })
    expect(resolveScheduleTime({ localTime, utcOffsetMinutes: 180 })).toMatchObject({ dueAt: new Date('2027-10-31T00:30:00Z') })
    expect(resolveScheduleTime({ localTime, utcOffsetMinutes: 120 })).toMatchObject({ dueAt: new Date('2027-10-31T01:30:00Z') })
    expect(resolveScheduleTime({ localTime, utcOffsetMinutes: 0 })).toEqual({ error: 'invalid_offset', offsets: [180, 120] })
  })
})
