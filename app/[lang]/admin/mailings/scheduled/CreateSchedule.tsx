'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import LocalizedLink from '@/components/LocalizedLink'
import { useAdminLocale } from '@/lib/use-admin-locale'
import { scheduledSnapshot } from '@/lib/mailings/scheduled-content'
import { documentForSend } from '@/lib/mailings/draft-send-model'
import { channelLabel } from '../AccountRecipientPicker'
import { contentProblems } from '../account-send-model'
import { letterProblems } from '../editor/mail-editor-model'
import { AudienceCountFailed, MailingBlockers } from '../MailingBlockers'
import { audienceBlocker, mailingBlockers } from '../mailing-blockers'
import { MAILINGS_PATH } from '../mailing-model'
import type { DraftPersistence } from '../useDraftPersistence'
import { ScheduleAudienceFields } from './ScheduleAudienceFields'
import { ScheduleTimeFields, useScheduleTime } from './ScheduleTimeFields'
import { useScheduleEstimate, type ScheduleEstimate } from './useScheduleEstimate'
import {
  defaultAudience, jsonBody, scheduleActionNotice, ScheduleApiError, scheduleErrorText, scheduleRequest, type Schedule,
} from './model'

export function ScheduleNotice({ text }: { text: string }): React.ReactElement {
  return <p role="status" className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium dark:border-green-800 dark:bg-green-900/20">
    {text}
  </p>
}

/** «Когда отправить»: now (the send button) or on a schedule (the date and time fields). */
export function ScheduleMode({ planned, setPlanned, disabled, idPrefix = 'mailing' }: {
  planned: boolean; setPlanned: (planned: boolean) => void; disabled: boolean; idPrefix?: string
}): React.ReactElement {
  const { l } = useAdminLocale()
  const option = (value: 'now' | 'later', label: string) => (
    <label htmlFor={`${idPrefix}-when-${value}`} className="flex cursor-pointer items-center gap-2 text-sm">
      <RadioGroupItem id={`${idPrefix}-when-${value}`} value={value} />{label}
    </label>
  )
  return <fieldset className="mailing-when">
    <legend className="mb-1 text-sm font-medium">{l('Когда отправить', 'When to send', 'Kad sūtīt')}</legend>
    <RadioGroup value={planned ? 'later' : 'now'} disabled={disabled} onValueChange={(value) => setPlanned(value === 'later')} className="flex flex-wrap gap-x-6 gap-y-2">
      {option('now', l('Сейчас', 'Now', 'Tagad'))}
      {option('later', l('Запланировать', 'Schedule', 'Ieplānot'))}
    </RadioGroup>
  </fieldset>
}

/** The automatic count of the scheduled audience: in progress, failed (with a retry) or the numbers. */
export function ScheduleAudienceCount({ preview }: { preview: ScheduleEstimate }): React.ReactElement | null {
  const { l } = useAdminLocale()
  const { estimate, error } = preview
  if (!preview.chosen) return null
  if (error) return <AudienceCountFailed onRetry={preview.retry}
    text={['forbidden', 'unauthorized', 'not_found'].includes(error) ? scheduleErrorText(error, l) : undefined} />
  return <div className="schedule-count space-y-1 rounded-md border bg-muted/25 p-3 text-sm" role="status">
    {!estimate ? <p>{l('Считаем получателей…', 'Counting recipients…', 'Skaita saņēmējus…')}</p> : <>
      <p>{l('Предварительно', 'Estimated', 'Aptuveni')} · {l('Получатели', 'Recipients', 'Saņēmēji')} {estimate.overLimit ? '> 500' : estimate.recipients}
        {!estimate.overLimit && <>{' · '}{l('Письма', 'Emails', 'E-pasti')} {estimate.email} · {l('Карточки', 'Account cards', 'Konta kartītes')} {estimate.app}</>}</p>
      <p className="text-xs text-muted-foreground">{l('Перед отправкой сервер пересчитает аудиторию и проверит права и согласия.', 'At send time the server recalculates the audience and rechecks permissions and consent.', 'Pirms nosūtīšanas serveris pārrēķinās auditoriju un atkārtoti pārbaudīs tiesības un piekrišanu.')}</p>
      {estimate.overLimit && <p className="text-destructive">{scheduleErrorText('too_many_recipients', l)}</p>}
      {estimate.recipients === 0 && <p className="text-amber-700 dark:text-amber-400">{l('Сейчас подходящих получателей нет. Если они не появятся к отправке, письма не уйдут.', 'There are no eligible recipients now. If none appear by the sending time, nothing is sent.', 'Pašlaik nav piemērotu saņēmēju. Ja līdz sūtīšanai tādi neparādīsies, nekas netiks nosūtīts.')}</p>}
    </>}
  </div>
}

export function CreateSchedule({ draft, disabled, confirmed = true, setBusy }: {
  draft: DraftPersistence; disabled: boolean; setBusy: (busy: boolean) => void
  /** «Это служебное сообщение, а не реклама»; a marketing mailing has no such step. */
  confirmed?: boolean
}): React.ReactElement {
  const { l } = useAdminLocale()
  const reasonsId = useId()
  // The audience starts as chosen in the form above and follows later changes there.
  const formAudience = defaultAudience(draft.content, draft.scenario)
  const formKey = JSON.stringify(formAudience)
  const [followed, setFollowed] = useState(formKey)
  const [audience, setAudience] = useState(formAudience)
  const [result, setResult] = useState<Schedule>()
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  if (followed !== formKey) {
    setFollowed(formKey)
    setAudience(formAudience)
    setError('')
  }
  const date = useScheduleTime()
  const content = scheduledSnapshot(draft.content, audience)
  const preview = useScheduleEstimate(draft.scenario, content, audience, !draft.readonly && !result)
  const blocked = disabled || draft.readonly || submitting
  const blockers = mailingBlockers({
    content: contentProblems({
      channel: content.channel, letter: letterProblems(content.subject, documentForSend(content.document)), card: content.card, scheduled: true,
    }),
    audience: audienceBlocker(preview.chosen, preview.count, true), confirmed, time: date.resolved,
  })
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
      <ScheduleAudienceFields audience={audience} onChange={setAudience} disabled={blocked} />
      <ScheduleAudienceCount preview={preview} />
      <p className="text-sm">{l('Каналы', 'Channels', 'Kanāli')} · {channelLabel(content.channel, l)}</p>
      <ScheduleTimeFields value={date} disabled={blocked} />
      <p className="text-xs text-muted-foreground">{l(
        'Изображения из библиотеки доступны по ссылке и до отправки.',
        'Library images are reachable by link even before sending.',
        'Bibliotēkas attēli ir pieejami pēc saites arī pirms nosūtīšanas.'
      )}</p>
      <div className="space-y-2">
        <Button type="button" disabled={blocked || blockers.length > 0} aria-describedby={reasonsId}
          onClick={() => void create()}>{l('Запланировать отправку', 'Schedule mailing', 'Ieplānot nosūtīšanu')}</Button>
        <MailingBlockers id={reasonsId} blockers={blocked ? [] : blockers} title={l('Чтобы запланировать отправку:', 'To schedule the mailing:', 'Lai ieplānotu nosūtīšanu:')} />
      </div>
    </>}
    {error && <p role="alert" className="text-sm text-destructive">
      {error === 'schedule_network'
        ? l('Ответ потерян. Проверьте вкладку «Запланированные».', 'The response was lost. Check the Scheduled tab.', 'Atbilde tika zaudēta. Pārbaudiet cilni «Ieplānotās».')
        : scheduleErrorText(error, l)}
    </p>}
  </section>
}
