import type { ScheduleTime } from './scheduled-input'

export const SCHEDULING_ZONE = 'Europe/Riga'
const formatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: SCHEDULING_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

type ResolvedTime = { dueAt: Date; localTime: string; utcOffsetMinutes: number; timeZone: typeof SCHEDULING_ZONE }
type TimeFailure = { error: 'invalid_local_time' | 'nonexistent_local_time' | 'offset_required' | 'invalid_offset'; offsets?: number[] }

export function resolveScheduleTime(input: ScheduleTime): ResolvedTime | TimeFailure {
  const utc = new Date(input.localTime + ':00Z')
  const minute = 60_000
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 16) !== input.localTime || utc.getUTCFullYear() < 2000) {
    return { error: 'invalid_local_time' }
  }
  // Sample the offsets on both sides of the local date, then round-trip the candidate instants.
  const offsets = new Set<number>()
  for (const days of [-1, 0, 1]) {
    const probe = new Date(utc.getTime() + days * 24 * 60 * minute)
    const localAsUtc = Date.parse(formatter.format(probe).replace(' ', 'T') + ':00Z')
    offsets.add((localAsUtc - probe.getTime()) / minute)
  }
  const options = [...offsets].map((offset): ResolvedTime => ({
    dueAt: new Date(utc.getTime() - offset * minute),
    localTime: input.localTime,
    utcOffsetMinutes: offset,
    timeZone: SCHEDULING_ZONE,
  })).filter(option => formatter.format(option.dueAt).replace(' ', 'T') === input.localTime)
    .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
  if (!options.length) return { error: 'nonexistent_local_time' }
  if (options.length === 1 && input.utcOffsetMinutes === undefined) return options[0]
  if (input.utcOffsetMinutes === undefined) return { error: 'offset_required', offsets: options.map(o => o.utcOffsetMinutes) }
  return options.find(o => o.utcOffsetMinutes === input.utcOffsetMinutes) ?? {
    error: 'invalid_offset', offsets: options.map(o => o.utcOffsetMinutes),
  }
}


export function scheduleTimeAt(dueAt: Date): ResolvedTime {
  const localTime = formatter.format(dueAt).replace(' ', 'T')
  const utcOffsetMinutes = (Date.parse(localTime + ':00Z') - Math.floor(dueAt.getTime() / 60_000) * 60_000) / 60_000
  return { dueAt, localTime, utcOffsetMinutes, timeZone: SCHEDULING_ZONE }
}
