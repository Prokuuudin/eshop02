'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import LocalizedLink from '@/components/LocalizedLink'
import { useAdminLocale } from '@/lib/use-admin-locale'
import { scheduledSnapshot } from '@/lib/mailings/scheduled-content'
import type { MailDraftContent, MailScenario } from '@/lib/mailings/saved-mail'
import type { ScheduledAudience } from '@/lib/mailings/scheduled-input'
import { channelLabel } from '../AccountRecipientPicker'
import { MAILINGS_PATH } from '../mailing-model'
import type { DraftPersistence } from '../useDraftPersistence'
import { ScheduleAudienceFields } from './ScheduleAudienceFields'
import { ScheduleTimeFields, useScheduleTime } from './ScheduleTimeFields'
import {
  defaultAudience, jsonBody, scheduleActionNotice, ScheduleApiError, scheduleErrorText, scheduleRequest, type Estimate, type Schedule,
} from './model'

export function ScheduleNotice({ text }: { text: string }): React.ReactElement {
  return <p role="status" className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium dark:border-green-800 dark:bg-green-900/20">
    {text}
  </p>
}

export function ScheduleMode({ planned, setPlanned, disabled }: {
  planned: boolean; setPlanned: (planned: boolean) => void; disabled: boolean
}): React.ReactElement {
  const { l } = useAdminLocale()
  return <div className="flex flex-wrap gap-2">
    <Button type="button" disabled={disabled} variant={planned ? 'outline' : 'default'} aria-pressed={!planned} onClick={() => setPlanned(false)}>
      {l('Отправить сейчас', 'Send now', 'Sūtīt tagad')}
    </Button>
    <Button type="button" disabled={disabled} variant={planned ? 'default' : 'outline'} aria-pressed={planned} onClick={() => setPlanned(true)}>
      {l('Запланировать', 'Schedule', 'Ieplānot')}
    </Button>
  </div>
}

export function EstimateSummary({ estimate }: { estimate: Estimate }): React.ReactElement {
  const { l } = useAdminLocale()
  return <div className="space-y-1 rounded-md border bg-muted/25 p-3 text-sm" role="status">
    <p>{l('Предварительно', 'Estimated', 'Aptuveni')} · {l('Получатели', 'Recipients', 'Saņēmēji')} {estimate.recipients}
      {' · '}{l('Письма', 'Emails', 'E-pasti')} {estimate.email} · {l('Карточки', 'Account cards', 'Konta kartītes')} {estimate.app}</p>
    <p className="text-xs text-muted-foreground">{l('Перед отправкой сервер пересчитает аудиторию и проверит права и согласия.', 'At send time the server recalculates the audience and rechecks permissions and consent.', 'Pirms nosūtīšanas serveris pārrēķinās auditoriju un atkārtoti pārbaudīs tiesības un piekrišanu.')}</p>
    {estimate.overLimit && <p className="text-destructive">{scheduleErrorText('too_many_recipients', l)}</p>}
  </div>
}

export function useScheduleEstimate(scenario: MailScenario, content: MailDraftContent, audience: ScheduledAudience): {
  current?: Estimate; valid: boolean; estimate: () => Promise<void>; estimating: boolean; estimateError: string
} {
  const body = { scenario, content: scheduledSnapshot(content, audience), audience }
  const key = JSON.stringify(body)
  const [stored, setStored] = useState<{ key: string; estimate: Estimate }>()
  const [estimating, setEstimating] = useState(false)
  const [estimateError, setEstimateError] = useState('')
  const valid = !('ids' in audience) || audience.ids.length > 0
  async function estimate() {
    setEstimating(true)
    setEstimateError('')
    try {
      const result = await scheduleRequest<{ estimate: Estimate }>('/estimate', jsonBody('POST', body))
      setStored({ key, estimate: result.estimate })
    } catch (error) {
      setEstimateError(error instanceof ScheduleApiError ? error.code : 'internal_error')
    } finally { setEstimating(false) }
  }
  return { current: stored?.key === key ? stored.estimate : undefined, valid, estimate, estimating, estimateError }
}

export function CreateSchedule({ draft, disabled, setBusy }: {
  draft: DraftPersistence; disabled: boolean; setBusy: (busy: boolean) => void
}): React.ReactElement {
  const { l } = useAdminLocale()
  const [audience, setAudience] = useState(() => defaultAudience(draft.content, draft.scenario))
  const [result, setResult] = useState<Schedule>()
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const date = useScheduleTime()
  const preview = useScheduleEstimate(draft.scenario, draft.content, audience)
  const blocked = disabled || draft.readonly || submitting
  async function create() {
    setSubmitting(true)
    setBusy(true)
    setError('')
    try {
      const saved = await draft.bridge.prepare()
      if (!saved.ok) { setError(saved.hint.error); return }
      try {
        const { mailing } = await scheduleRequest<{ mailing: Schedule }>('', jsonBody('POST', {
          draftId: saved.draftId, draftRevision: saved.draftRevision, time: date.time, audience,
        }))
        await draft.bridge.settle({ status: 200, data: { draft: { status: 'scheduled', revision: saved.draftRevision + 1 } } })
        setResult(mailing)
      } catch (error) {
        if (error instanceof ScheduleApiError) {
          await draft.bridge.settle({ status: error.status, data: { error: error.code } })
          setError(error.code)
        } else {
          await draft.bridge.settle('network')
          setError('schedule_network')
        }
      }
    } finally { setBusy(false); setSubmitting(false) }
  }
  return <section className="space-y-4 rounded-lg border p-3 sm:p-4">
    {result || draft.readonly ? <div className="space-y-2">
      {result && <ScheduleNotice text={scheduleActionNotice('created', result.localTime, l)} />}
      <p role={result ? undefined : 'status'}>
        <LocalizedLink className="underline" href={MAILINGS_PATH + '/scheduled' + (result ? '?task=' + result.taskId : '')}>
          {l('Открыть запланированные рассылки', 'Open scheduled mailings', 'Atvērt ieplānotās izsūtnes')}
        </LocalizedLink>
      </p>
    </div> : <>
      <ScheduleAudienceFields audience={audience} onChange={setAudience} disabled={blocked || preview.estimating} />
      <p className="text-sm">{l('Каналы', 'Channels', 'Kanāli')} · {channelLabel(scheduledSnapshot(draft.content, audience).channel, l)}</p>
      <p className="text-xs text-muted-foreground">{l(
        'Файлы из общей библиотеки доступны по публичным ссылкам. Изображения для публикации только при запуске добавляйте через «Редактировать» во вкладке «Запланированные».',
        'Shared library images have public URLs. To keep a new image private until execution, add it with Edit in the Scheduled tab.',
        'Kopīgās bibliotēkas attēliem ir publiskas saites. Lai jauns attēls paliktu privāts līdz izpildei, pievienojiet to ar «Rediģēt» cilnē «Ieplānotās».'
      )}</p>
      <ScheduleTimeFields value={date} disabled={blocked} />
      <Button type="button" variant="outline" disabled={blocked || preview.estimating || !preview.valid} onClick={() => void preview.estimate()}>
        {l('Проверить аудиторию', 'Check audience', 'Pārbaudīt auditoriju')}
      </Button>
      {preview.current && <EstimateSummary estimate={preview.current} />}
      <div>
        <Button type="button" disabled={blocked || preview.estimating || !preview.current || preview.current.overLimit || !date.resolved || 'error' in date.resolved}
          onClick={() => void create()}>{l('Запланировать отправку', 'Schedule mailing', 'Ieplānot nosūtīšanu')}</Button>
      </div>
    </>}
    {(error || preview.estimateError) && <p role="alert" className="text-sm text-destructive">
      {error === 'schedule_network'
        ? l('Ответ потерян. Проверьте вкладку «Запланированные».', 'The response was lost. Check the Scheduled tab.', 'Atbilde tika zaudēta. Pārbaudiet cilni «Ieplānotās».')
        : scheduleErrorText(error || preview.estimateError, l)}
    </p>}
  </section>
}
