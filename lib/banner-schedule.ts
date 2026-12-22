import { z } from 'zod'
import { resolveScheduleTime } from '@/lib/mailings/scheduled-time'

/**
 * Display period of a banner. Both ends are UTC instants (ISO strings); null means no limit on that side.
 * The period is [startsAt, endsAt): the banner appears at startsAt and disappears exactly at endsAt.
 * Kept in KeyValueSetting BANNER_SCHEDULES_KEY as { [bannerId]: BannerSchedule }; a banner without an
 * entry has no limits and behaves as before scheduling existed.
 */
export type BannerSchedule = { startsAt: string | null; endsAt: string | null }
export type BannerScheduleStatus = 'disabled' | 'scheduled' | 'completed' | 'active'
export const BANNER_SCHEDULES_KEY = 'banner-schedules'
export const NO_SCHEDULE: BannerSchedule = { startsAt: null, endsAt: null }

type Schedulable = { active: boolean; startsAt?: string | null; endsAt?: string | null }

/** null: no limit. NaN: an unreadable value, which never lets the banner through. */
function bound(value: string | null | undefined): number | null {
  return value == null ? null : Date.parse(value)
}

/** The manual switch wins over dates: a switched-off banner is "disabled" whatever its period. */
export function bannerScheduleStatus(banner: Schedulable, now: Date = new Date()): BannerScheduleStatus {
  if (!banner.active) return 'disabled'
  const time = now.getTime()
  const start = bound(banner.startsAt)
  const end = bound(banner.endsAt)
  if (start !== null && !(time >= start)) return 'scheduled'
  if (end !== null && !(time < end)) return 'completed'
  return 'active'
}

export function isBannerLive(banner: Schedulable, now: Date = new Date()): boolean {
  return bannerScheduleStatus(banner, now) === 'active'
}

/** Both ends set: the end must come after the start. One-sided and open periods are always valid. */
export function isValidBannerSchedule(schedule: BannerSchedule): boolean {
  const start = bound(schedule.startsAt)
  const end = bound(schedule.endsAt)
  if (Number.isNaN(start) || Number.isNaN(end)) return false
  return start === null || end === null || end > start
}

export class InvalidBannerScheduleError extends Error {
  constructor() {
    super('invalid_schedule_range')
    this.name = 'InvalidBannerScheduleError'
  }
}

/** Stored map, read defensively: anything but a string or null on a side counts as "no limit". */
export function parseBannerSchedules(value: unknown): Record<string, BannerSchedule> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const side = (raw: unknown) => (typeof raw === 'string' ? raw : null)
  const schedules: Record<string, BannerSchedule> = {}
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue
    const { startsAt, endsAt } = entry as Record<string, unknown>
    schedules[id] = { startsAt: side(startsAt), endsAt: side(endsAt) }
  }
  return schedules
}

/** Admin input for one end: local wall-clock time in Europe/Riga, as scheduled mailings take it. */
const localTimeInput = z.strictObject({
  localTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u),
  utcOffsetMinutes: z.number().int().min(-840).max(840).optional(),
})
const boundInput = z.union([z.null(), localTimeInput])

export type BannerScheduleField = 'startsAt' | 'endsAt'
export type BannerScheduleInputError = {
  error: 'invalid_schedule_time'
  field: BannerScheduleField
  /** Why: malformed input, a local time skipped or repeated by a clock change, or a wrong offset choice. */
  reason: 'invalid_input' | 'invalid_local_time' | 'nonexistent_local_time' | 'offset_required' | 'invalid_offset'
  /** For a repeated hour: the UTC offsets (minutes) to choose from. */
  offsets?: number[]
}

/**
 * Turns the admin request's startsAt/endsAt into UTC instants. A side that is absent stays unchanged,
 * null removes the limit, { localTime, utcOffsetMinutes? } sets it. Anything else is rejected, so a
 * client cannot store an instant that bypassed the Europe/Riga conversion.
 */
export function resolveBannerScheduleInput(
  item: Record<string, unknown>,
): { ok: true; changes: Partial<BannerSchedule> } | ({ ok: false } & BannerScheduleInputError) {
  const changes: Partial<BannerSchedule> = {}
  for (const field of ['startsAt', 'endsAt'] as const) {
    if (item[field] === undefined) continue
    const parsed = boundInput.safeParse(item[field])
    if (!parsed.success) return { ok: false, error: 'invalid_schedule_time', field, reason: 'invalid_input' }
    if (parsed.data === null) {
      changes[field] = null
      continue
    }
    const resolved = resolveScheduleTime(parsed.data)
    if ('error' in resolved) {
      return {
        ok: false, error: 'invalid_schedule_time', field, reason: resolved.error,
        ...(resolved.offsets ? { offsets: resolved.offsets } : {}),
      }
    }
    changes[field] = resolved.dueAt.toISOString()
  }
  return { ok: true, changes }
}

/**
 * The admin request item with startsAt/endsAt replaced by resolved UTC instants (only the sides it
 * names). A non-object item passes through unchanged and fails later exactly as before scheduling.
 */
export function resolveBannerScheduleItem(
  item: unknown,
): { ok: true; item: unknown } | ({ ok: false } & BannerScheduleInputError) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: true, item }
  const resolved = resolveBannerScheduleInput(item as Record<string, unknown>)
  if (!resolved.ok) return resolved
  const rest: Record<string, unknown> = { ...item }
  delete rest.startsAt
  delete rest.endsAt
  return { ok: true, item: { ...rest, ...resolved.changes } }
}

/** Response body for a rejected schedule input. */
export function scheduleError({ error, field, reason, offsets }: BannerScheduleInputError): BannerScheduleInputError {
  return { error, field, reason, ...(offsets ? { offsets } : {}) }
}
