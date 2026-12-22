import type { ScheduleTime } from '@/lib/mailings/scheduled-input'
import { resolveScheduleTime, scheduleTimeAt } from '@/lib/mailings/scheduled-time'
import { bannerScheduleStatus, type BannerScheduleStatus } from '@/lib/banner-schedule'
import type { useAdminLocale } from '@/lib/use-admin-locale'

type Translate = ReturnType<typeof useAdminLocale>['l']

/** Form value of one end: Riga wall-clock time; an empty localTime means no limit on that side. */
export type BannerScheduleForm = { startsAt: ScheduleTime; endsAt: ScheduleTime }
export type BannerScheduleField = keyof BannerScheduleForm
export const EMPTY_SCHEDULE_TIME: ScheduleTime = { localTime: '' }

/** A stored UTC instant as Riga time; the offset is kept so a repeated autumn hour stays the one saved. */
export function scheduleTimeFromInstant(instant: string | null): ScheduleTime {
  if (!instant) return EMPTY_SCHEDULE_TIME
  const time = new Date(instant)
  if (!Number.isFinite(time.getTime())) return EMPTY_SCHEDULE_TIME
  const { localTime, utcOffsetMinutes } = scheduleTimeAt(time)
  return { localTime, utcOffsetMinutes }
}

/** Request value of one end (see lib/banner-schedule.ts): null removes the limit. */
export function scheduleInput(time: ScheduleTime): ScheduleTime | null {
  if (!time.localTime) return null
  return time.utcOffsetMinutes === undefined
    ? { localTime: time.localTime }
    : { localTime: time.localTime, utcOffsetMinutes: time.utcOffsetMinutes }
}

export type ScheduleProblem =
  | 'invalid_local_time' | 'nonexistent_local_time' | 'offset_required' | 'invalid_offset' | 'invalid_input'
  | 'invalid_schedule_range'

/** The instants the form describes, or the first problem the server would also refuse. */
export function resolveScheduleForm(form: BannerScheduleForm):
  | { ok: true; startsAt: string | null; endsAt: string | null }
  | { ok: false; field: BannerScheduleField | null; problem: ScheduleProblem } {
  const instants: { startsAt: string | null; endsAt: string | null } = { startsAt: null, endsAt: null }
  for (const field of ['startsAt', 'endsAt'] as const) {
    const input = scheduleInput(form[field])
    if (!input) continue
    const resolved = resolveScheduleTime(input)
    if ('error' in resolved) return { ok: false, field, problem: resolved.error }
    instants[field] = resolved.dueAt.toISOString()
  }
  if (instants.startsAt && instants.endsAt && Date.parse(instants.endsAt) <= Date.parse(instants.startsAt)) {
    return { ok: false, field: 'endsAt', problem: 'invalid_schedule_range' }
  }
  return { ok: true, ...instants }
}

export function scheduleProblemText(problem: string, l: Translate): string {
  switch (problem) {
    case 'nonexistent_local_time':
      return l(
        'Этого времени в Риге нет: при переходе на летнее время часы переводятся вперёд. Выберите другое время.',
        'This time does not exist in Riga: the clocks move forward for summer time. Choose another time.',
        'Šāda laika Rīgā nav: pārejot uz vasaras laiku, pulkstenis tiek pagriezts uz priekšu. Izvēlieties citu laiku.',
      )
    case 'offset_required': case 'invalid_offset':
      return l(
        'Это время повторяется при переходе на зимнее время. Выберите первое или второе вхождение.',
        'This time occurs twice when the clocks go back. Choose the first or the second occurrence.',
        'Šis laiks atkārtojas, pārejot uz ziemas laiku. Izvēlieties pirmo vai otro reizi.',
      )
    case 'invalid_schedule_range':
      return l(
        'Окончание показа должно быть позже начала.',
        'The display end must be later than the start.',
        'Rādīšanas beigām jābūt vēlākām par sākumu.',
      )
    default:
      return l(
        'Укажите корректные дату и время.',
        'Enter a valid date and time.',
        'Norādiet derīgu datumu un laiku.',
      )
  }
}

export function scheduleFieldLabel(field: BannerScheduleField, l: Translate): string {
  return field === 'startsAt'
    ? l('Начало показа', 'Display start', 'Rādīšanas sākums')
    : l('Окончание показа', 'Display end', 'Rādīšanas beigas')
}

/** Message for a rejected save: the server's schedule codes, or null when the error is not about the period. */
export function scheduleErrorFromResponse(body: unknown, l: Translate): string | null {
  if (!body || typeof body !== 'object') return null
  const { error, field, reason } = body as { error?: unknown; field?: unknown; reason?: unknown }
  if (error === 'invalid_schedule_range') return scheduleProblemText('invalid_schedule_range', l)
  if (error !== 'invalid_schedule_time') return null
  const label = field === 'startsAt' || field === 'endsAt' ? `${scheduleFieldLabel(field, l)}: ` : ''
  return label + scheduleProblemText(typeof reason === 'string' ? reason : '', l)
}

export const BANNER_STATUS_CLASSES: Record<BannerScheduleStatus, string> = {
  active: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  scheduled: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-400',
  completed: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  disabled: 'bg-muted text-gray-500',
}

export function bannerStatusLabel(status: BannerScheduleStatus, l: Translate): string {
  switch (status) {
    case 'active': return l('Активен', 'Active', 'Aktīvs')
    case 'scheduled': return l('Запланирован', 'Scheduled', 'Ieplānots')
    case 'completed': return l('Завершён', 'Completed', 'Pabeigts')
    case 'disabled': return l('Отключён', 'Disabled', 'Atspējots')
  }
}

/** "24.12.2026 10:00" in Riga time. */
export function formatRigaTime(instant: string): string {
  const { localTime } = scheduleTimeAt(new Date(instant))
  const [date, time] = localTime.split('T')
  const [year, month, day] = date.split('-')
  return `${day}.${month}.${year} ${time}`
}

/** Period line for the banner list; null for a banner shown without limits. */
export function bannerPeriodText(banner: { startsAt: string | null; endsAt: string | null }, l: Translate): string | null {
  const valid = (value: string | null) => (value && Number.isFinite(Date.parse(value)) ? value : null)
  const start = valid(banner.startsAt)
  const end = valid(banner.endsAt)
  if (!start && !end) return null
  const from = start ? l(`с ${formatRigaTime(start)}`, `from ${formatRigaTime(start)}`, `no ${formatRigaTime(start)}`) : l('сразу', 'now', 'uzreiz')
  const to = end ? l(`до ${formatRigaTime(end)}`, `until ${formatRigaTime(end)}`, `līdz ${formatRigaTime(end)}`) : l('без окончания', 'no end', 'bez beigām')
  return `${l('Показ', 'Display', 'Rādīšana')}: ${from} — ${to} (${l('время Риги', 'Riga time', 'Rīgas laiks')})`
}

/** Status the form would get if saved now, for the hint next to the period fields. */
export function formStatus(active: boolean, form: BannerScheduleForm, now: Date): BannerScheduleStatus | null {
  const resolved = resolveScheduleForm(form)
  return resolved.ok ? bannerScheduleStatus({ active, startsAt: resolved.startsAt, endsAt: resolved.endsAt }, now) : null
}

/** Next moment a listed banner changes status by itself, so an open page can recheck exactly then. */
export function nextScheduleChange(banners: Array<{ active: boolean; startsAt: string | null; endsAt: string | null }>, now: number): number | null {
  let next: number | null = null
  for (const banner of banners) {
    if (!banner.active) continue
    for (const instant of [banner.startsAt, banner.endsAt]) {
      const time = instant ? Date.parse(instant) : Number.NaN
      if (Number.isFinite(time) && time > now && (next === null || time < next)) next = time
    }
  }
  return next
}
