'use client'

import { useEffect, useId, useState } from 'react'
import { Input } from '@/components/ui/input'
import { useAdminLocale } from '@/lib/use-admin-locale'
import { resolveScheduleTime } from '@/lib/mailings/scheduled-time'
import type { ScheduleTime } from '@/lib/mailings/scheduled-input'
import { scheduleErrorText, scheduleTimeState, type ResolvedScheduleTime } from './model'

const MAX_TIMER_MS = 2 ** 31 - 1

export function useScheduleTime(initial = ''): {
  time: ScheduleTime; resolved: ResolvedScheduleTime | null
  setLocalTime: (value: string) => void; setOffset: (offset: number) => void
} {
  const [localTime, setLocalTime] = useState(initial)
  // After rescheduling, require a fresh selection if the local hour repeats.
  const [offset, setOffset] = useState<number>()
  const time: ScheduleTime = { localTime, utcOffsetMinutes: offset }
  const [now, setNow] = useState(() => Date.now())
  const resolved = scheduleTimeState(time, now)
  // A time chosen earlier passes while the page stays open: look again at that very moment.
  const dueAt = resolved && 'dueAt' in resolved ? resolved.dueAt.getTime() : null
  useEffect(() => {
    if (dueAt === null) return
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(dueAt - Date.now(), 0), MAX_TIMER_MS))
    return () => clearTimeout(timer)
  }, [dueAt, now])
  return {
    time, resolved,
    setLocalTime: (value: string) => { setLocalTime(value); setOffset(undefined); setNow(Date.now()) },
    setOffset: (value: number) => { setOffset(value); setNow(Date.now()) },
  }
}

export function ScheduleTimeFields({ value, disabled, label }: {
  value: ReturnType<typeof useScheduleTime>; disabled: boolean
  /** Field caption; the Europe/Riga zone is always appended. Defaults to the mailing wording. */
  label?: string
}): React.ReactElement {
  const { l } = useAdminLocale()
  const id = useId()
  const error = value.resolved && 'error' in value.resolved ? value.resolved : null
  const ambiguity = value.time.localTime ? resolveScheduleTime({ localTime: value.time.localTime }) : null
  const options = ambiguity && 'error' in ambiguity && ambiguity.error === 'offset_required' ? ambiguity.offsets : undefined
  return <div className="space-y-2">
    <label htmlFor={id} className="block text-sm font-medium">{label ?? l('Дата и время в Риге', 'Date and time in Riga', 'Datums un laiks Rīgā')} (Europe/Riga)</label>
    <Input id={id} className="w-full sm:max-w-sm" type="datetime-local" value={value.time.localTime} disabled={disabled}
      onChange={event => value.setLocalTime(event.target.value)} />
    {options && <fieldset className="space-y-2 rounded-md border p-3 text-sm" disabled={disabled}>
      <legend>{l('Этот час повторяется при переводе часов', 'This hour occurs twice when the clocks change', 'Pulksteņa maiņā šī stunda atkārtojas')}</legend>
      {options.map((offset, index) => <label key={offset} className="flex items-center gap-2">
        <input type="radio" name={id} checked={value.time.utcOffsetMinutes === offset} onChange={() => value.setOffset(offset)} />
        {index === 0 ? l('Первое время', 'First occurrence', 'Pirmā reize') : l('Второе время', 'Second occurrence', 'Otrā reize')} (UTC{offsetLabel(offset)})
      </label>)}
    </fieldset>}
    {error && error.error !== 'offset_required' && <p role="alert" className="text-sm text-destructive">{scheduleErrorText(error.error, l)}</p>}
  </div>
}

export function offsetLabel(offset: number): string {
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')
  const minutes = String(Math.abs(offset) % 60).padStart(2, '0')
  return (offset < 0 ? '-' : '+') + hours + ':' + minutes
}
