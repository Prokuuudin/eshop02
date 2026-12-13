'use client'

import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useAdminLocale } from '@/lib/use-admin-locale'
import { BROADCAST_BANNER_MAX_BYTES, broadcastBannerMime } from '@/lib/broadcast-banner'
import { isScheduledBroadcast, scheduledSnapshot } from '@/lib/mailings/scheduled-content'
import { NOTIFICATION_ACCENT } from '@/lib/mailings/render-email'
import type { MailDraftContent } from '@/lib/mailings/saved-mail'
import { AccountCardFields, AttachmentsField } from '../AccountCardFields'
import { AccountChannelField } from '../AccountRecipientPicker'
import { MailContentFields } from '../editor/MailContentFields'
import { useMailDraft } from '../editor/useMailDraft'
import type { MailImageUpload } from '../editor/useMailImages'
import { useAccountSend } from '../useAccountSend'
import { EstimateSummary, useScheduleEstimate } from './CreateSchedule'
import { ScheduleAudienceFields } from './ScheduleAudienceFields'
import { jsonBody, scheduleErrorText, ScheduleApiError, scheduleRequest, type ScheduleDetail } from './model'

export function EditSchedule({ mailing, onSaved, onClose }: {
  mailing: ScheduleDetail & { content: MailDraftContent; audience: NonNullable<ScheduleDetail['audience']> };
  onSaved: (value: ScheduleDetail) => void; onClose: () => void
}): React.ReactElement {
  const { l } = useAdminLocale()
  const [name, setName] = useState(mailing.name)
  const [audience, setAudience] = useState(mailing.audience)
  const [revision, setRevision] = useState(mailing.revision)
  const [privateNames, setPrivateNames] = useState(mailing.privateImages.map(image => image.name))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const editor = useMailDraft({ subject: mailing.content.subject, doc: mailing.content.document })
  const broadcast = isScheduledBroadcast(audience)
  const account = useAccountSend({
    type: mailing.content.type, draft: editor, initialFilter: 'all', active: false,
    initial: { selectedIds: [], channel: mailing.content.channel, card: mailing.content.card, attachments: mailing.content.attachments },
  })
  const content = scheduledSnapshot({
    ...mailing.content, subject: editor.subject, document: editor.doc, channel: account.channel,
    card: account.card, attachments: account.attachments.map(({ path, name, size, mimeType }) => ({ path, name, size, mimeType })),
  }, audience)
  const preview = useScheduleEstimate(mailing.scenario, content, audience)
  const locked = busy || conflict || preview.estimating
  function report(caught: unknown) {
    if (caught instanceof ScheduleApiError) {
      setError(caught.code)
      if (caught.status === 409 || caught.status === 404 || caught.status === 403 || caught.status === 401) setConflict(true)
    } else setError('internal_error')
  }
  async function upload(file: File): Promise<MailImageUpload> {
    if (!file.size || !broadcastBannerMime(file.type)) return { error: 'format' }
    if (file.size > BROADCAST_BANNER_MAX_BYTES) return { error: 'size' }
    setBusy(true)
    setError('')
    try {
      const result = await scheduleRequest<{ name: string; revision: number }>('/' + mailing.taskId + '/images', {
        method: 'POST', headers: { 'Content-Type': file.type, 'X-Mailing-Revision': String(revision) }, body: file,
      })
      setPrivateNames(names => [...names, result.name])
      setRevision(result.revision)
      return { name: result.name }
    } catch (caught) { report(caught); return { error: 'upload' } }
    finally { setBusy(false) }
  }
  const draft = { ...editor, images: {
    ...editor.images, upload,
    src: (asset: string) => privateNames.includes(asset)
      ? '/api/admin/mailings/scheduled/' + mailing.taskId + '/images/' + encodeURIComponent(asset)
      : '/api/media/' + encodeURIComponent(asset),
  } }
  async function save() {
    setBusy(true)
    setError('')
    try {
      const { mailing: saved } = await scheduleRequest<{ mailing: ScheduleDetail }>('/' + mailing.taskId, jsonBody('PATCH', {
        action: 'edit', expectedRevision: revision, name, content, audience,
      }))
      onSaved(saved)
    } catch (caught) { report(caught) }
    finally { setBusy(false) }
  }
  return <div className="space-y-4">
    <label className="block space-y-1 text-sm">{l('Название', 'Name', 'Nosaukums')}
      <Input value={name} onChange={event => setName(event.target.value)} maxLength={100} disabled={locked} />
    </label>
    <ScheduleAudienceFields audience={audience} onChange={setAudience} disabled={locked} />
    {!broadcast && <AccountChannelField state={account} idPrefix="schedule-edit" disabled={locked}
      hint={l('Доставка учитывает настройки и согласия получателей.', 'Delivery respects recipient preferences and consent.', 'Piegāde ievēro saņēmēju iestatījumus un piekrišanu.')} />}
    {content.channel !== 'app' && <MailContentFields draft={draft} idPrefix="schedule-edit" disabled={locked} errorBlock={null}
      unsubscribe={content.type === 'promo'} accent={NOTIFICATION_ACCENT[content.type]} />}
    {!broadcast && content.channel !== 'email' && <AccountCardFields state={account} draft={draft} idPrefix="schedule-edit" disabled={locked} />}
    {!broadcast && <AttachmentsField state={account} disabled={locked} />}
    <p className="text-xs text-muted-foreground">{l('Новые изображения здесь приватны до запуска. Файлы из медиатеки общедоступны.', 'New images here remain private until sending starts. Library files are public.', 'Šeit pievienotie attēli ir privāti līdz izsūtīšanas sākumam. Bibliotēkas faili ir publiski.')}</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={locked || !preview.valid} onClick={() => void preview.estimate()}>{l('Проверить аудиторию', 'Check audience', 'Pārbaudīt auditoriju')}</Button>
      <Button type="button" disabled={locked || !preview.valid || preview.current?.overLimit} onClick={() => void save()}>{l('Сохранить изменения', 'Save changes', 'Saglabāt izmaiņas')}</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>{conflict
        ? l('Открыть текущую версию', 'Open current version', 'Atvērt pašreizējo versiju')
        : l('Закрыть редактор', 'Close editor', 'Aizvērt redaktoru')}</Button>
    </div>
    {preview.current && <EstimateSummary estimate={preview.current} />}
    {(error || preview.estimateError) && <p role="alert" className="text-sm text-destructive">{scheduleErrorText(error || preview.estimateError, l)}</p>}
  </div>
}
