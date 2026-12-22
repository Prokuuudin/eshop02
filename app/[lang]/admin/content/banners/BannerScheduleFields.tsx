'use client'

import React from 'react'
import { Button } from '@/components/ui/button'
import { useAdminLocale } from '@/lib/use-admin-locale'
import { resolveScheduleTime } from '@/lib/mailings/scheduled-time'
import { ScheduleTimeFields } from '../../mailings/scheduled/ScheduleTimeFields'
import type { BannerForm } from './banner-model'
import {
  BANNER_STATUS_CLASSES, EMPTY_SCHEDULE_TIME, bannerStatusLabel, formStatus, resolveScheduleForm,
  scheduleFieldLabel, scheduleProblemText, type BannerScheduleField,
} from './banner-schedule-form'

type Props = {
  form: BannerForm
  setForm: React.Dispatch<React.SetStateAction<BannerForm>>
  disabled: boolean
  now: number
}

/** Display period of the edited banner: two Riga date-time fields shared with scheduled mailings. */
export function BannerScheduleFields({ form, setForm, disabled, now }: Props): React.ReactElement {
  const { l } = useAdminLocale()
  const field = (name: BannerScheduleField) => {
    const time = form[name]
    return {
      time,
      // Past times are allowed here: an end already passed simply makes the banner "Completed".
      resolved: time.localTime ? resolveScheduleTime(time) : null,
      // A new local time drops the earlier choice of a repeated autumn hour, as in mailings.
      setLocalTime: (localTime: string) => setForm((current) => ({ ...current, [name]: { localTime } })),
      setOffset: (utcOffsetMinutes: number) => setForm((current) => ({ ...current, [name]: { ...current[name], utcOffsetMinutes } })),
    }
  }
  const resolved = resolveScheduleForm(form)
  const status = formStatus(form.active, form, new Date(now))
  return (
    <fieldset className="banner-schedule space-y-3 rounded-md border border-border bg-card/60 p-3">
      <legend className="banner-schedule__legend px-1 text-sm font-medium">
        {l('Период показа', 'Display period', 'Rādīšanas periods')}
      </legend>
      <p className="banner-schedule__hint text-xs text-muted-foreground">
        {l(
          'Время по Риге. Пустое поле — без ограничения: без начала баннер показывается сразу, без окончания — пока его не отключат.',
          'Riga time. An empty field means no limit: without a start the banner shows at once, without an end until it is switched off.',
          'Rīgas laiks. Tukšs lauks nozīmē bez ierobežojuma: bez sākuma baneris tiek rādīts uzreiz, bez beigām — līdz to atspējo.',
        )}
      </p>
      <div className="banner-schedule__fields grid grid-cols-1 gap-3 md:grid-cols-2">
        {(['startsAt', 'endsAt'] as const).map((name) => (
          <div key={name} className="banner-schedule__field space-y-1">
            <ScheduleTimeFields value={field(name)} disabled={disabled} label={scheduleFieldLabel(name, l)} />
            <Button
              type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs"
              disabled={disabled || !form[name].localTime}
              onClick={() => setForm((current) => ({ ...current, [name]: EMPTY_SCHEDULE_TIME }))}
            >
              {l('Очистить — без ограничения', 'Clear — no limit', 'Notīrīt — bez ierobežojuma')}
            </Button>
          </div>
        ))}
      </div>
      {!resolved.ok && resolved.problem === 'invalid_schedule_range' && (
        <p role="alert" className="banner-schedule__error text-sm text-destructive">{scheduleProblemText(resolved.problem, l)}</p>
      )}
      {status && (
        <p className="banner-schedule__status flex flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
          {l('Статус после сохранения:', 'Status after saving:', 'Statuss pēc saglabāšanas:')}
          <span className={`rounded-full px-2 py-0.5 font-medium ${BANNER_STATUS_CLASSES[status]}`}>{bannerStatusLabel(status, l)}</span>
          {status === 'completed' && l('окончание уже прошло, на сайте баннер не появится.', 'the end has already passed; the banner will not appear on the site.', 'beigas jau pagājušas, baneris vietnē neparādīsies.')}
          {status === 'disabled' && l('«Активен: Нет» скрывает баннер при любых датах.', '"Active: No" hides the banner whatever the dates.', '"Aktīvs: Nē" paslēpj baneri neatkarīgi no datumiem.')}
        </p>
      )}
    </fieldset>
  )
}
