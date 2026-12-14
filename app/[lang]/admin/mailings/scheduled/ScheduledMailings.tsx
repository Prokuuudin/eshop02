'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import LocalizedLink from '@/components/LocalizedLink'
import ConfirmActionDialog from '@/components/ConfirmActionDialog'
import { useAdminLocale } from '@/lib/use-admin-locale'
import { NOTIFICATION_ACCENT } from '@/lib/mailings/render-email'
import { AccountCardPreview } from '../AccountCardFields'
import { EmailPreview } from '../EmailPreview'
import { useSampleMailVars } from '../editor/MailContentFields'
import { previewMailHtml } from '../editor/mail-editor-model'
import { channelLabel } from '../AccountRecipientPicker'
import { MailingsTabs } from '../MailingsTabs'
import { MAILINGS_PATH } from '../mailing-model'
import { EstimateSummary, ScheduleNotice, useScheduleEstimate } from './CreateSchedule'
import { EditSchedule } from './EditSchedule'
import { ScheduleTimeFields, offsetLabel, useScheduleTime } from './ScheduleTimeFields'
import {
  awaitingWorker, jsonBody, SCHEDULE_POLL_MS, scheduleActionNotice, scheduleErrorText, ScheduleApiError, scheduleRequest, scheduleStatus,
  type ScheduleAction, type ScheduleDetail, type Schedule,
} from './model'

function channels(mailing: Schedule): 'both' | 'app' | 'email' {
  return mailing.channels.length === 2 ? 'both' : mailing.channels[0] ?? 'email'
}

function EstimateDetails({ item }: { item: ScheduleDetail }): React.ReactElement | null {
  if (!item.content || !item.audience || item.mailSendId) return null
  return <EstimateAction item={item} content={item.content} audience={item.audience} />
}
function EstimateAction({ item, content, audience }: {
  item: ScheduleDetail; content: NonNullable<ScheduleDetail['content']>; audience: NonNullable<ScheduleDetail['audience']>
}): React.ReactElement {
  const { l } = useAdminLocale()
  const preview = useScheduleEstimate(item.scenario, content, audience)
  return <div className="space-y-2">
    <Button type="button" variant="outline" disabled={preview.estimating} onClick={() => void preview.estimate()}>
      {l('Оценить аудиторию', 'Estimate audience', 'Aplēst auditoriju')}
    </Button>
    {preview.current && <EstimateSummary estimate={preview.current} />}
    {preview.estimateError && <p role="alert" className="text-destructive">{scheduleErrorText(preview.estimateError, l)}</p>}
  </div>
}

function ContentPreview({ item }: { item: ScheduleDetail }): React.ReactElement | null {
  const { l } = useAdminLocale()
  const vars = useSampleMailVars()
  const content = item.content
  if (!content || item.mailSendId) return null
  const imageSrc = (name: string) => item.privateImages.some(image => image.name === name)
    ? '/api/admin/mailings/scheduled/' + item.taskId + '/images/' + encodeURIComponent(name)
    : '/api/media/' + encodeURIComponent(name)
  const html = content.channel === 'app' ? null : previewMailHtml(content.document, vars,
    typeof window === 'undefined' ? '' : window.location.origin, {
      accent: NOTIFICATION_ACCENT[content.type], unsubscribe: content.type === 'promo', assetSrc: imageSrc,
    })
  return <details className="space-y-3 rounded-md border p-3">
    <summary className="cursor-pointer text-sm font-medium">{l('Предпросмотр содержимого', 'Content preview', 'Satura priekšskatījums')}</summary>
    {content.channel !== 'app' && <EmailPreview subject={content.subject} html={html} />}
    {content.channel !== 'email' && <AccountCardPreview card={content.card} type={content.type} attachments={content.attachments} imageSrc={imageSrc} />}
  </details>
}

type Group = { channel: string; status: string; count: number }
function DeliverySummary({ sendId }: { sendId: string }): React.ReactElement {
  const { l } = useAdminLocale()
  const [groups, setGroups] = useState<Group[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/admin/mailings/history/' + encodeURIComponent(sendId), { cache: 'no-store', signal: controller.signal })
      .then(async res => {
        if (res.ok) {
          const detail = await res.json() as { totals?: { groups?: Group[] } }
          if (!controller.signal.aborted) setGroups(detail.totals?.groups ?? [])
        }
      }).catch(() => undefined)
    return () => controller.abort()
  }, [sendId])
  const count = (status: string) => (groups ?? []).filter(group => group.status === status).reduce((total, group) => total + group.count, 0)
  const unknown = count('smtp_unknown')
  const accepted = count('smtp_accepted')
  const cards = count('app_created')
  const losses = count('failed_confirmed') + count('not_started')
  const pending = count('started') + count('pending')
  return <div className="space-y-2">
    {groups && <div className="rounded-md border bg-muted/25 p-3 text-sm">
      {unknown > 0 ? <p className="font-medium">{l('Исход неизвестен', 'Outcome unknown', 'Rezultāts nav zināms')} · {unknown}</p>
        : !pending && losses > 0 && accepted + cards > 0 ? <p className="font-medium">{l('Частично', 'Partial', 'Daļēji')}</p>
        : !pending && accepted + cards === 0 ? <p className="font-medium">{l('Без доставки', 'No deliveries', 'Bez piegādes')}</p> : null}
      <p>{l('Принято SMTP', 'Accepted by SMTP', 'SMTP pieņēma')} {accepted} · {l('Карточки', 'Account cards', 'Konta kartītes')} {cards}</p>
    </div>}
    <LocalizedLink className="inline-block text-sm underline" href={MAILINGS_PATH + '/history?sendId=' + encodeURIComponent(sendId)}>
      {l('Посмотреть отправку в истории', 'Open the send in history', 'Atvērt sūtījumu vēsturē')}
    </LocalizedLink>
  </div>
}

function Details({ item, onChanged, reload, error, setError, notice }: {
  item: ScheduleDetail; onChanged: (item: ScheduleDetail, action?: ScheduleAction) => void; reload: () => void
  error: string; setError: (error: string) => void; notice: string
}): React.ReactElement {
  const { l, locale } = useAdminLocale()
  const date = useScheduleTime(item.localTime)
  const [panel, setPanel] = useState<'edit' | 'move' | null>(null)
  const [busy, setBusy] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const allowed = !item.mailSendId && ['scheduled', 'missed', 'needs_attention'].includes(item.task.status)
  async function change(action: 'reschedule' | 'cancel' | 'send_now') {
    setBusy(true)
    setError('')
    try {
      const { mailing } = await scheduleRequest<{ mailing: ScheduleDetail }>('/' + item.taskId, jsonBody('PATCH', {
        action, expectedRevision: item.revision, ...(action === 'reschedule' ? { time: date.time } : {}),
      }))
      setPanel(null)
      onChanged(mailing, action)
    } catch (caught) {
      setError(caught instanceof ScheduleApiError ? caught.code : 'internal_error')
      if (caught instanceof ScheduleApiError && [401, 403, 404, 409].includes(caught.status)) {
        setBlocked(true)
        reload()
      }
    } finally { setBusy(false) }
  }
  return <section className="min-w-0 space-y-4 rounded-lg border p-3 sm:p-5" aria-labelledby="scheduled-detail">
    <div>
      <h2 id="scheduled-detail" className="break-words text-xl font-semibold">{item.name || l('Без названия', 'Untitled', 'Bez nosaukuma')}</h2>
      <p className="text-sm">{scheduleStatus(item.task.status, l)} · {channelLabel(channels(item), l)}</p>
      <p className="text-sm text-muted-foreground">{item.localTime.replace('T', ' ')} · Europe/Riga (UTC{offsetLabel(item.utcOffsetMinutes)})</p>
      <p className="text-xs text-muted-foreground">{l('Обновлено', 'Updated', 'Atjaunināts')} {new Date(item.updatedAt).toLocaleString(locale, { timeZone: 'Europe/Riga', dateStyle: 'medium', timeStyle: 'short' })}</p>
      {!!item.content?.subject && <p className="break-words text-sm">{item.content.subject}</p>}
      {item.task.resultCode && !['completed', 'cancelled'].includes(item.task.resultCode) && (
        <p className="mt-2 text-sm">{scheduleErrorText(item.task.resultCode, l)}</p>
      )}
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{scheduleErrorText(error, l)}</p>}
    {notice && <ScheduleNotice text={notice} />}
    {item.mailSendId && <DeliverySummary key={item.mailSendId + item.task.status} sendId={item.mailSendId} />}
    {item.task.status === 'cancelled' && <LocalizedLink href={MAILINGS_PATH + '?draft=' + encodeURIComponent(item.draftId)} className="text-sm underline">
      {l('Открыть черновик', 'Open draft', 'Atvērt melnrakstu')}
    </LocalizedLink>}
    {panel === 'edit' && item.content && item.audience ? (
      <EditSchedule mailing={{ ...item, content: item.content, audience: item.audience }} onSaved={onChanged} onClose={() => {
        setPanel(null)
        reload()
      }} />
    ) : <>
      {!panel && <ContentPreview item={item} />}
      {!panel && allowed && <EstimateDetails item={item} />}
      {allowed && <div className="flex flex-wrap gap-2">
        {item.task.status === 'scheduled' && <Button type="button" variant="outline" disabled={busy || blocked}
          onClick={() => setPanel('edit')}>{l('Редактировать', 'Edit', 'Rediģēt')}</Button>}
        <Button type="button" variant="outline" disabled={busy || blocked} onClick={() => setPanel(panel === 'move' ? null : 'move')}>
          {l('Перенести', 'Reschedule', 'Pārcelt')}
        </Button>
        <ConfirmActionDialog title={l('Поставить в очередь на отправку?', 'Queue for immediate sending?', 'Ievietot rindā tūlītējai sūtīšanai?')}
          description={l('Ближайший проход обработчика подхватит эту задачу.', 'The next worker pass will pick up this task.', 'Nākamais izpildītāja cikls paņems šo uzdevumu.')}
          confirmLabel={l('Подтвердить запуск', 'Confirm send', 'Apstiprināt sūtīšanu')}
          cancelLabel={l('Назад', 'Back', 'Atpakaļ')} onConfirm={() => void change('send_now')}
          trigger={<Button type="button" disabled={busy || blocked}>{l('Отправить сейчас', 'Send now', 'Sūtīt tagad')}</Button>} />
        <ConfirmActionDialog title={l('Отменить расписание?', 'Cancel this schedule?', 'Atcelt šo grafiku?')}
          description={l('Исходный черновик снова будет доступен для редактирования.', 'The original draft will become editable again.', 'Sākotnējo melnrakstu atkal varēs rediģēt.')}
          confirmLabel={l('Отменить рассылку', 'Cancel mailing', 'Atcelt izsūtni')}
          cancelLabel={l('Назад', 'Back', 'Atpakaļ')} onConfirm={() => void change('cancel')}
          trigger={<Button type="button" variant="outline" disabled={busy || blocked}>{l('Отменить', 'Cancel', 'Atcelt')}</Button>} />
      </div>}
      {panel === 'move' && allowed && <div className="space-y-3">
        <ScheduleTimeFields value={date} disabled={busy || blocked} />
        <Button type="button" disabled={busy || blocked || !date.resolved || 'error' in date.resolved} onClick={() => void change('reschedule')}>
          {l('Сохранить новое время', 'Save new time', 'Saglabāt jauno laiku')}
        </Button>
      </div>}
    </>}
  </section>
}

export function ScheduledMailings({ initialTask }: { initialTask: string | null }): React.ReactElement {
  const { l } = useAdminLocale()
  const [rows, setRows] = useState<Schedule[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [selected, setSelected] = useState(initialTask)
  const [detail, setDetail] = useState<ScheduleDetail | null>(null)
  const [error, setError] = useState('')
  const [listError, setListError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [version, setVersion] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void scheduleRequest<{ mailings: Schedule[]; next: string | null }>('', { signal: controller.signal }).then(page => {
      if (!controller.signal.aborted) { setRows(page.mailings); setNext(page.next); setListError(''); setLoaded(true) }
    }).catch(caught => { if (!controller.signal.aborted) setListError(caught instanceof ScheduleApiError ? caught.code : 'internal_error') })
    return () => controller.abort()
  }, [version])
  useEffect(() => {
    if (!selected) return
    const controller = new AbortController()
    void scheduleRequest<{ mailing: ScheduleDetail }>('/' + selected, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setDetail(result.mailing)
    }).catch(caught => {
      if (!controller.signal.aborted) { setDetail(null); setError(caught instanceof ScheduleApiError ? caught.code : 'internal_error') }
    })
    return () => controller.abort()
  }, [selected, version])

  const [notice, setNotice] = useState<{ taskId: string; action: ScheduleAction; text: string } | null>(null)
  const shown = detail?.taskId === selected ? detail : null
  const queuedNow = !!shown && notice?.taskId === shown.taskId && notice.action === 'send_now'
  // The worker sends outside this page: while it is due or running, recheck so the outcome appears here.
  useEffect(() => {
    if (!shown || !awaitingWorker(shown.task, queuedNow, Date.now())) return
    const timer = window.setTimeout(() => setVersion(value => value + 1), SCHEDULE_POLL_MS)
    return () => window.clearTimeout(timer)
  }, [shown, queuedNow, version])
  // "Queued" stops being true once the worker has taken the task out of scheduled/running.
  const noticeText = shown && notice?.taskId === shown.taskId
    && !(queuedNow && !['scheduled', 'running'].includes(shown.task.status)) ? notice.text : ''

  const reload = () => setVersion(value => value + 1)
  async function loadMore() {
    setLoadingMore(true)
    try {
      const page = await scheduleRequest<{ mailings: Schedule[]; next: string | null }>('?after=' + encodeURIComponent(next ?? ''))
      setRows(old => [...old, ...page.mailings])
      setNext(page.next)
      setListError('')
    } catch (caught) { setListError(caught instanceof ScheduleApiError ? caught.code : 'internal_error') }
    finally { setLoadingMore(false) }
  }
  return <main className="mailing-center w-full space-y-5 py-4">
    <div><h1 className="text-3xl font-bold">{l('Запланированные рассылки', 'Scheduled mailings', 'Ieplānotās izsūtnes')}</h1><MailingsTabs current="scheduled" /></div>
    <Button type="button" variant="outline" onClick={() => { setError(''); reload() }}>{l('Обновить', 'Refresh', 'Atjaunināt')}</Button>
    {listError && <p role="alert" className="text-destructive">{scheduleErrorText(listError, l)}</p>}
    {!loaded && !listError && <p role="status">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>}
    {loaded && !rows.length && !listError && <p className="text-muted-foreground">{l('Запланированных рассылок нет.', 'No scheduled mailings.', 'Nav ieplānotu izsūtņu.')}</p>}
    <div className="grid gap-4 lg:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
      <div className="space-y-2">
        <ul className="space-y-2">{rows.map(row => <li key={row.taskId}>
          <Button type="button" variant={selected === row.taskId ? 'secondary' : 'outline'} aria-pressed={selected === row.taskId}
            onClick={() => { setError(''); setNotice(null); setSelected(row.taskId) }}
            className="h-auto w-full flex-col items-start gap-1 whitespace-normal p-3 text-left">
            <span className="break-words">{row.name || l('Без названия', 'Untitled', 'Bez nosaukuma')}</span>
            <span className="text-xs">{scheduleStatus(row.task.status, l)} · {row.localTime.replace('T', ' ')}</span>
          </Button>
        </li>)}</ul>
        {next && <Button type="button" variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>{l('Ещё', 'Load more', 'Ielādēt vēl')}</Button>}
      </div>
      {shown ? <Details key={shown.taskId + ':' + shown.revision + ':' + shown.task.status} item={shown}
        onChanged={(item, action) => {
          setError('')
          setNotice(action ? { taskId: item.taskId, action, text: scheduleActionNotice(action, item.localTime, l) } : null)
          setDetail(item)
          reload()
        }} reload={reload} error={error} setError={setError} notice={noticeText} />
        : error ? <p role="alert" className="text-destructive">{scheduleErrorText(error, l)}</p>
          : selected && <p role="status">{l('Загрузка рассылки…', 'Loading mailing…', 'Ielādē izsūtni…')}</p>}
    </div>
  </main>
}
