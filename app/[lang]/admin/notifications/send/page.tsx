'use client'

import React, { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslation } from '@/lib/use-translation'
import { reportAdminError } from '@/lib/admin-ui-errors'
import { useAdminLocale } from '@/lib/use-admin-locale'
import { ChevronDown, Info } from 'lucide-react'
import LocalizedLink from '@/components/LocalizedLink'
import { planRecipient, type AppExclusion, type DeliveryCounts, type EmailExclusion, type NotificationType } from '@/lib/notification-eligibility'

type DbUser = {
  id: string
  email: string
  name: string | null
  phone: string | null
  cardNumber: string | null
  notificationChannel: 'app' | 'email' | 'both'
  notificationsSubscribed: boolean
  marketingConsent: boolean
  /** Confirmed newsletter sign-up for the address: a basis for promo email, not for in-app promo. */
  newsletterSubscribed: boolean
  marketingSuppressed: boolean
}

type DeliveryFilter = 'all' | 'email' | 'app' | 'both' | 'disabled' | 'promo_email' | 'promo_app'
/** The promo filters list who may receive promo: they only make sense with the type promo. */
const isPromoFilter = (filter: DeliveryFilter): boolean => filter === 'promo_email' || filter === 'promo_app'
type UploadedAsset = { path: string; name: string; size: number; mimeType: string }

type SendResult = {
  selected?: number
  ineligibleSkipped?: number
  appDelivered?: number
  emailsPlanned?: number
  emailsSent?: number
  emailsFailed?: number
  appExcluded?: Record<AppExclusion, number>
  emailExcluded?: Record<EmailExclusion, number>
  emailsStoppedAtSend?: { opted_out: number; no_consent: number }
}

type Preview = DeliveryCounts & {
  /** Selection and type this preview was computed for (client-side only). */
  key: string
  selected: number
  ineligibleSkipped: number
  unreachableIds: string[]
  unsubscribeAvailable: boolean
}

export default function AdminNotificationsSendPage(): React.ReactElement {
  const { t } = useTranslation()
  const { l } = useAdminLocale()

  // Users state
  const [users, setUsers] = useState<DbUser[]>([])
  const [usersLoading, setUsersLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [deliveryFilter, setDeliveryFilter] = useState<DeliveryFilter>('all')
  const [page, setPage] = useState(0)
  const [total, setTotal] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  // Form state
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [type, setType] = useState<NotificationType>('info')
  const [link, setLink] = useState('')
  const [attachments, setAttachments] = useState<UploadedAsset[]>([])
  const [uploading, setUploading] = useState(false)

  // Send state
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<SendResult | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [sendError, setSendError] = useState('')
  const [helpExpanded, setHelpExpanded] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewErrorKey, setPreviewErrorKey] = useState('')

  const emailReasonText = (reason: EmailExclusion): string => ({
    no_consent: l('нет согласия на рекламу и подписки newsletter', 'no marketing consent or newsletter sign-up', 'nav piekrišanas reklāmai un jaunumu abonementa'),
    opted_out: l('отписан от рассылок', 'unsubscribed from mailings', 'atteicies no sūtījumiem'),
    invalid_email: l('некорректный email', 'invalid email', 'nederīgs e-pasts'),
    notifications_off: l('уведомления не включены', 'notifications not enabled', 'paziņojumi nav ieslēgti'),
    channel: l('канал без email', 'channel without email', 'kanāls bez e-pasta'),
  })[reason]
  const appReasonText = (reason: AppExclusion): string => ({
    no_consent: l('нет согласия на рекламу', 'no marketing consent', 'nav piekrišanas reklāmai'),
    opted_out: l('отписан от рассылок', 'unsubscribed from mailings', 'atteicies no sūtījumiem'),
    notifications_off: l('уведомления не включены', 'notifications not enabled', 'paziņojumi nav ieslēgti'),
    channel: l('канал без кабинета', 'channel without account', 'kanāls bez konta'),
  })[reason]
  const planFor = (u: DbUser) => planRecipient(type, u)
  const previewKey = `${type}|${[...selectedIds].sort().join(',')}`
  // Only a preview computed for exactly this selection and type is shown.
  const currentPreview = preview?.key === previewKey ? preview : null
  const isReachable = (u: DbUser) => { const plan = planFor(u); return plan.app || plan.email }

  // Exact count from the server for the current selection and type (same planning as the send).
  useEffect(() => {
    // An empty selection shows no preview (see `selectedIds.size > 0` below); nothing to fetch.
    if (selectedIds.size === 0) return
    const controller = new AbortController()
    const ids = [...selectedIds]
    const requestKey = `${type}|${[...ids].sort().join(',')}`
    const timer = setTimeout(() => {
      fetch('/api/admin/notifications/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: ids, type, dryRun: true }),
        signal: controller.signal,
      })
        .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() as Promise<Omit<Preview, 'key'>> })
        .then((data) => setPreview({ ...data, key: requestKey }))
        .catch((error) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setPreviewErrorKey(requestKey) })
    }, 400)
    return () => { clearTimeout(timer); controller.abort() }
  }, [selectedIds, type])

  const removeUnreachable = () => {
    if (!currentPreview?.unreachableIds.length) return
    const drop = new Set(currentPreview.unreachableIds)
    setSelectedIds((prev) => new Set([...prev].filter((id) => !drop.has(id))))
  }

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
    setUsersLoading(true)
    const params = new URLSearchParams({ take: '50', skip: String(page * 50) })
    if (search.trim()) params.set('search', search.trim())
    if (deliveryFilter !== 'all') params.set('delivery', deliveryFilter)
    fetch(`/api/admin/notifications/recipients?${params}`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load users')
        return res.json()
      })
      .then((data) => {
        if (Array.isArray(data.users)) {
          setUsers(data.users)
          setTotal(typeof data.total === 'number' ? data.total : data.users.length)
        }
      })
      .catch((error) => {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          reportAdminError(error, l('Получатели рассылки', 'Broadcast recipients', 'Izsūtnes saņēmēji'))
        }
      })
      .finally(() => {
        setUsersLoading(false)
      })
    }, 300)
    return () => { clearTimeout(timer); controller.abort() }
  }, [deliveryFilter, l, page, search])

  const reachableUsers = users.filter(isReachable)
  const allFilteredSelected =
    reachableUsers.length > 0 && reachableUsers.every((u) => selectedIds.has(u.id))

  const toggleUser = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        if (next.size < 500) next.add(id)
      }
      return next
    })
  }

  const selectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      // Only clients who would receive this type through at least one channel.
      reachableUsers.forEach((u) => { if (next.size < 500) next.add(u.id) })
      return next
    })
  }

  const deselectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      users.forEach((u) => next.delete(u.id))
      return next
    })
  }

  const clearSelection = () => {
    setSelectedIds(new Set())
  }

  const validate = (): string[] => {
    const errs: string[] = []
    if (selectedIds.size === 0) errs.push(t('admin.notifications.error.noRecipients'))
    if (!title.trim()) errs.push(t('admin.notifications.error.noTitle'))
    if (!message.trim()) errs.push(t('admin.notifications.error.noMessage'))
    if (title.trim().length > 150) errs.push('Title: maximum 150 characters')
    if (message.trim().length > 5000) errs.push('Message: maximum 5000 characters')
    if (link.trim() && !/^\/(?!\/)/u.test(link.trim())) errs.push('Only an internal path beginning with / is allowed')
    return errs
  }

  const handleSend = async () => {
    setResult(null)
    setSendError('')
    const errs = validate()
    if (errs.length > 0) {
      setErrors(errs)
      return
    }
    setErrors([])
    setSending(true)
    try {
      const res = await fetch('/api/admin/notifications/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userIds: Array.from(selectedIds),
          title: title.trim(),
          message: message.trim(),
          type,
          link: link.trim() || undefined,
          attachments: attachments.map(({ path, name }) => ({ path, name })),
        }),
      })
      let data: Record<string, unknown> = {}
      try { data = await res.json() } catch {}
      if (!res.ok) {
        setSendError(data.error === 'unsubscribe_unavailable'
          ? l('Рекламный email не отправлен: не настроена ссылка отписки.', 'Marketing email not sent: the unsubscribe link is not configured.', 'Reklāmas e-pasts nav nosūtīts: nav iestatīta atteikšanās saite.')
          : typeof data.error === 'string' ? data.error : 'Error')
      } else {
        setResult(data as typeof result)
      }
    } catch {
      setSendError('Network error')
    } finally {
      setSending(false)
    }
  }

  const uploadAsset = async (file: File): Promise<UploadedAsset> => {
    const form = new FormData()
    form.set('file', file)
    form.set('kind', 'attachment')
    const response = await fetch('/api/admin/notifications/assets', { method: 'POST', body: form })
    const data = await response.json() as UploadedAsset & { error?: string }
    if (!response.ok) throw new Error(data.error ?? 'upload_failed')
    return data
  }

  const handleAttachmentUpload = async (files: FileList | null) => {
    if (!files?.length) return
    if (attachments.length + files.length > 3) { setSendError('Maximum 3 attachments'); return }
    setUploading(true); setSendError('')
    try {
      const uploaded: UploadedAsset[] = []
      for (const file of Array.from(files)) uploaded.push(await uploadAsset(file))
      setAttachments((current) => [...current, ...uploaded])
    } catch (error) { setSendError(error instanceof Error ? error.message : 'upload_failed') } finally { setUploading(false) }
  }

  return (
    <main className="w-full py-4 space-y-6 text-foreground">
        {/* Header */}
        <div>
          <h1 className="text-3xl font-bold">{t('admin.notifications.title')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('admin.notifications.subtitle')}
          </p>
        </div>

        <section className="overflow-hidden rounded-xl border border-sky-200 bg-sky-50/70 dark:border-sky-900 dark:bg-sky-950/25" aria-labelledby="notification-help-title">
          <button
            type="button"
            aria-expanded={helpExpanded}
            aria-controls="notification-help-content"
            onClick={() => setHelpExpanded((expanded) => !expanded)}
            className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-sky-100/70 dark:hover:bg-sky-900/30 ${helpExpanded ? 'border-b border-sky-200 dark:border-sky-900' : ''}`}
          >
            <Info className="mt-0.5 h-5 w-5 shrink-0 text-sky-700 dark:text-sky-300" />
            <div className="min-w-0 flex-1">
              <h2 id="notification-help-title" className="font-semibold text-sky-950 dark:text-sky-100">
                {l('Как отправить уведомление', 'How to send a notification', 'Kā nosūtīt paziņojumu')}
              </h2>
              <p className="mt-0.5 text-xs text-sky-800/80 dark:text-sky-200/80">
                {l('Проверьте получателей и содержимое перед отправкой — отменить уже отправленное сообщение нельзя.', 'Review recipients and content before sending — a sent message cannot be recalled.', 'Pirms nosūtīšanas pārbaudiet saņēmējus un saturu — nosūtītu ziņu atsaukt nevar.')}
              </p>
            </div>
            <span className="mt-0.5 flex shrink-0 items-center gap-1 text-xs font-medium text-sky-800 dark:text-sky-200">
              {helpExpanded
                ? l('Свернуть', 'Collapse', 'Sakļaut')
                : l('Развернуть', 'Expand', 'Izvērst')}
              <ChevronDown className={`h-4 w-4 transition-transform ${helpExpanded ? 'rotate-180' : ''}`} />
            </span>
          </button>
          {helpExpanded && <div id="notification-help-content" className="grid gap-4 px-4 py-4 text-sm text-sky-950 dark:text-sky-100 md:grid-cols-2 xl:grid-cols-4">
            <div>
              <p className="font-semibold">1. {l('Выберите клиентов', 'Select clients', 'Izvēlieties klientus')}</p>
              <p className="mt-1 text-xs leading-relaxed text-sky-800/80 dark:text-sky-200/75">
                {l('Используйте поиск и страницы. Выбор сохраняется; максимум 500 получателей.', 'Use search and pagination. Selection is preserved; maximum 500 recipients.', 'Izmantojiet meklēšanu un lapas. Izvēle saglabājas; ne vairāk kā 500 saņēmēju.')}
              </p>
            </div>
            <div>
              <p className="font-semibold">2. {l('Подготовьте сообщение', 'Prepare the message', 'Sagatavojiet ziņu')}</p>
              <p className="mt-1 text-xs leading-relaxed text-sky-800/80 dark:text-sky-200/75">
                {l('Заголовок — до 150, текст — до 5000 символов. Ссылка должна начинаться с /.', 'Title: up to 150; message: up to 5,000 characters. Links must start with /.', 'Virsraksts līdz 150, teksts līdz 5000 rakstzīmēm. Saitei jāsākas ar /.')}
              </p>
            </div>
            <div>
              <p className="font-semibold">3. {l('Добавьте оформление', 'Add media', 'Pievienojiet noformējumu')}</p>
              <p className="mt-1 text-xs leading-relaxed text-sky-800/80 dark:text-sky-200/75">
                {l('Можно загрузить до 3 изображений или PDF по 10 MB (всего до 20 MB).', 'Upload up to 3 images or PDFs of 10 MB each (20 MB total).', 'Var augšupielādēt līdz 3 attēliem vai PDF failiem pa 10 MB (kopā 20 MB).')}
              </p>
            </div>
            <div>
              <p className="font-semibold">4. {l('Проверьте доставку', 'Review delivery', 'Pārbaudiet piegādi')}</p>
              <p className="mt-1 text-xs leading-relaxed text-sky-800/80 dark:text-sky-200/75">
                {l('Канал выбирает клиент в своём кабинете. Рекламный email (тип promo) уходит только клиентам с согласием на рекламу или подтверждённой подпиской newsletter и без отписки, независимо от настроек уведомлений; promo в кабинете — только при согласии на рекламу в аккаунте. Счётчик под списком показывает точное число получателей.', 'Clients choose their channel in their account. A marketing email (type promo) goes only to clients with marketing consent or a confirmed newsletter sign-up and no opt-out, regardless of notification settings; promo in the account needs the account\'s own marketing consent. The counter below the list shows the exact number of recipients.', 'Klients izvēlas kanālu savā kontā. Reklāmas e-pasts (tips promo) tiek sūtīts tikai klientiem ar piekrišanu reklāmai vai apstiprinātu jaunumu abonementu un bez atteikuma neatkarīgi no paziņojumu iestatījumiem; promo kontā — tikai ar piekrišanu reklāmai kontā. Skaitītājs zem saraksta rāda precīzu saņēmēju skaitu.')}
              </p>
            </div>
          </div>}
        </section>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Left: User selection */}
          <section className="rounded-lg border border-border bg-card p-6 space-y-4">
            {/* Search */}
            <div>
              <label className="block text-sm font-medium mb-1">
                {t('admin.notifications.form.search')}
              </label>
              <Input
                placeholder={t('admin.notifications.form.searchPlaceholder')}
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(0) }}
              />
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium">
                {l('Канал доставки', 'Delivery channel', 'Piegādes kanāls')}
              </label>
              <Select
                value={deliveryFilter}
                onValueChange={(value) => {
                  const next = value as DeliveryFilter
                  setDeliveryFilter(next)
                  setPage(0)
                  // A promo filter lists who may receive promo: the message type follows it.
                  if (isPromoFilter(next)) setType('promo')
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{l('Все клиенты', 'All clients', 'Visi klienti')}</SelectItem>
                  <SelectItem value="email">{l('Email', 'Email', 'E-pasts')}</SelectItem>
                  <SelectItem value="app">{l('Кабинет', 'Account', 'Konts')}</SelectItem>
                  <SelectItem value="both">{l('Email и кабинет', 'Email and account', 'E-pasts un konts')}</SelectItem>
                  <SelectItem value="disabled">{l('Уведомления не включены', 'Notifications not enabled', 'Paziņojumi nav ieslēgti')}</SelectItem>
                  <SelectItem value="promo_email">{l('Promo: доступен рекламный email', 'Promo: marketing email allowed', 'Promo: reklāmas e-pasts atļauts')}</SelectItem>
                  <SelectItem value="promo_app">{l('Promo: доступно в кабинете', 'Promo: allowed in account', 'Promo: atļauts kontā')}</SelectItem>
                </SelectContent>
              </Select>
              <p className="notifications-send__audience-hint mt-2 text-xs text-muted-foreground">
                {l('Здесь только клиенты с аккаунтом. Вся маркетинговая аудитория, включая подписчиков newsletter без аккаунта, с выбором всех или отдельных получателей — в разделе ', 'Only clients with an account are listed here. The whole marketing audience, including newsletter subscribers without an account, with all or individual recipients to pick, is in ', 'Šeit ir tikai klienti ar kontu. Visa mārketinga auditorija, arī jaunumu abonenti bez konta, ar iespēju izvēlēties visus vai atsevišķus saņēmējus, ir sadaļā ')}
                <LocalizedLink href="/admin/customers/segments" className="font-medium text-primary underline-offset-2 hover:underline">
                  {l('Клиенты → Сегменты → Рассылка', 'Customers → Segments → Broadcast', 'Klienti → Segmenti → Izsūtne')}
                </LocalizedLink>
                .
              </p>
            </div>

            {/* Select all / Deselect all controls */}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={allFilteredSelected ? deselectAll : selectAll}
                className="text-xs text-emerald-700 dark:text-emerald-400 hover:underline"
              >
                {allFilteredSelected ? t('admin.notifications.form.clearSelection') : t('admin.notifications.form.selectAll')}
              </button>
              {selectedIds.size > 0 && (
                <>
                  <span className="inline-flex items-center rounded-full bg-emerald-100 dark:bg-emerald-900/40 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                    {t('admin.notifications.form.selectedCount', undefined, { count: selectedIds.size })} / 500
                  </span>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="text-xs text-muted-foreground hover:underline"
                  >
                    {t('admin.notifications.form.clearSelection')}
                  </button>
                </>
              )}
            </div>

            {/* User list */}
            <div className="max-h-80 overflow-y-auto rounded-md border border-border divide-y divide-border">
              {usersLoading ? (
                <p className="px-4 py-3 text-sm text-muted-foreground">
                  {t('common.loading')}
                </p>
              ) : users.length === 0 ? (
                <p className="px-4 py-3 text-sm text-muted-foreground">
                  {t('admin.notifications.form.noUsers')}
                </p>
              ) : (
                users.map((u) => {
                  const plan = planFor(u)
                  const reachable = plan.app || plan.email
                  return (
                  <label
                    key={u.id}
                    className={`flex items-center gap-3 px-4 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-800/50 ${reachable || selectedIds.has(u.id) ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
                  >
                    <Checkbox
                      checked={selectedIds.has(u.id)}
                      // Unreachable clients cannot be added; an existing selection can always be removed.
                      disabled={!reachable && !selectedIds.has(u.id)}
                      onCheckedChange={() => toggleUser(u.id)}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-mono truncate">{u.email}</p>
                      {u.name && (
                        <p className="text-xs text-muted-foreground truncate">{u.name}</p>
                      )}
                      {(u.phone || u.cardNumber) && <p className="text-xs text-muted-foreground truncate">{[u.phone, u.cardNumber].filter(Boolean).join(' · ')}</p>}
                      <p className="text-xs text-muted-foreground">
                        {u.notificationsSubscribed
                          ? l(`Канал: ${u.notificationChannel}`, `Channel: ${u.notificationChannel}`, `Kanāls: ${u.notificationChannel}`)
                          : l('Уведомления не включены', 'Notifications not enabled', 'Paziņojumi nav ieslēgti')}
                      </p>
                      <p className="text-xs">
                        <span className={plan.email ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                          Email: {plan.email ? '✓' : `✗ ${emailReasonText(plan.emailReason!)}`}
                        </span>
                        {' · '}
                        <span className={plan.app ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                          {l('Кабинет', 'Account', 'Konts')}: {plan.app ? '✓' : `✗ ${appReasonText(plan.appReason!)}`}
                        </span>
                      </p>
                    </div>
                  </label>
                  )
                })
              )}
            </div>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <Button variant="outline" size="sm" disabled={page === 0 || usersLoading} onClick={() => setPage((p) => p - 1)}>←</Button>
              <span>{page + 1} / {Math.max(1, Math.ceil(total / 50))} · {total}</span>
              <Button variant="outline" size="sm" disabled={(page + 1) * 50 >= total || usersLoading} onClick={() => setPage((p) => p + 1)}>→</Button>
            </div>

            {selectedIds.size > 0 && (
              <div className="notifications-send__preview space-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs" aria-live="polite">
                {!currentPreview ? (
                  previewErrorKey === previewKey
                    ? <p className="text-red-700 dark:text-red-300">{l('Не удалось рассчитать получателей. Сервер проверит всё при отправке.', 'Could not calculate recipients. The server checks everything when sending.', 'Neizdevās aprēķināt saņēmējus. Serveris visu pārbaudīs sūtīšanas brīdī.')}</p>
                    : <p className="text-muted-foreground">{t('common.loading')}</p>
                ) : (
                  <>
                    <p className="text-sm font-medium">
                      {l(
                        `Тип ${type}: email получат ${currentPreview.email}, в кабинет — ${currentPreview.app} из ${currentPreview.selected}`,
                        `Type ${type}: ${currentPreview.email} will get the email, ${currentPreview.app} in the account, of ${currentPreview.selected}`,
                        `Tips ${type}: e-pastu saņems ${currentPreview.email}, kontā — ${currentPreview.app} no ${currentPreview.selected}`,
                      )}
                    </p>
                    {(Object.entries(currentPreview.emailExcluded) as [EmailExclusion, number][]).some(([, n]) => n > 0) && (
                      <p className="text-muted-foreground">
                        {l('Без email', 'No email', 'Bez e-pasta')}: {(Object.entries(currentPreview.emailExcluded) as [EmailExclusion, number][]).filter(([, n]) => n > 0).map(([reason, n]) => `${emailReasonText(reason)} — ${n}`).join('; ')}
                      </p>
                    )}
                    {(Object.entries(currentPreview.appExcluded) as [AppExclusion, number][]).some(([, n]) => n > 0) && (
                      <p className="text-muted-foreground">
                        {l('Без кабинета', 'Not in account', 'Ne kontā')}: {(Object.entries(currentPreview.appExcluded) as [AppExclusion, number][]).filter(([, n]) => n > 0).map(([reason, n]) => `${appReasonText(reason)} — ${n}`).join('; ')}
                      </p>
                    )}
                    {currentPreview.ineligibleSkipped > 0 && (
                      <p className="text-muted-foreground">
                        {l(`Не являются активными клиентами: ${currentPreview.ineligibleSkipped}`, `Not active customers: ${currentPreview.ineligibleSkipped}`, `Nav aktīvi klienti: ${currentPreview.ineligibleSkipped}`)}
                      </p>
                    )}
                    {currentPreview.unreachableIds.length > 0 && (
                      <button type="button" onClick={removeUnreachable} className="text-amber-700 hover:underline dark:text-amber-400">
                        {l(
                          `Убрать из выбора тех, кто ничего не получит (${currentPreview.unreachableIds.length})`,
                          `Remove those who will receive nothing (${currentPreview.unreachableIds.length})`,
                          `Noņemt tos, kuri neko nesaņems (${currentPreview.unreachableIds.length})`,
                        )}
                      </button>
                    )}
                    {!currentPreview.unsubscribeAvailable && (
                      <p className="font-medium text-red-700 dark:text-red-300">
                        {l(
                          'Рекламный email сейчас нельзя отправить: не настроена ссылка отписки (NEWSLETTER_UNSUB_SECRET).',
                          'Marketing email cannot be sent now: the unsubscribe link is not configured (NEWSLETTER_UNSUB_SECRET).',
                          'Reklāmas e-pastu pašlaik nevar nosūtīt: nav iestatīta atteikšanās saite (NEWSLETTER_UNSUB_SECRET).',
                        )}
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
          </section>

          {/* Right: Notification form */}
          <section className="rounded-lg border border-border bg-card p-6 space-y-4">
            {/* Title */}
            <div>
              <label className="block text-sm font-medium mb-1">
                {t('admin.notifications.form.title')}
                <span className="text-red-500 ml-0.5">*</span>
              </label>
              <Input
                placeholder={t('admin.notifications.form.titlePlaceholder')}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={150}
              />
              <p className="mt-1 text-right text-xs text-muted-foreground">{title.length} / 150</p>
            </div>

            {/* Message */}
            <div>
              <label className="block text-sm font-medium mb-1">
                {t('admin.notifications.form.message')}
                <span className="text-red-500 ml-0.5">*</span>
              </label>
              <Textarea
                placeholder={t('admin.notifications.form.messagePlaceholder')}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={4}
                maxLength={5000}
              />
              <p className="mt-1 text-right text-xs text-muted-foreground">{message.length} / 5000</p>
            </div>

            {/* Type */}
            <div>
              <label className="block text-sm font-medium mb-1">
                {t('admin.notifications.form.type')}
              </label>
              <Select
                value={type}
                onValueChange={(v) => {
                  // A promo filter and a non-promo type contradict each other: not selectable.
                  if (isPromoFilter(deliveryFilter) && v !== 'promo') return
                  setType(v as NotificationType)
                }}
              >
                <SelectTrigger className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="info" disabled={isPromoFilter(deliveryFilter)}>info</SelectItem>
                  <SelectItem value="success" disabled={isPromoFilter(deliveryFilter)}>success</SelectItem>
                  <SelectItem value="warning" disabled={isPromoFilter(deliveryFilter)}>warning</SelectItem>
                  <SelectItem value="promo">promo</SelectItem>
                </SelectContent>
              </Select>
              {isPromoFilter(deliveryFilter) && (
                <p className="notifications-send__type-hint mt-1 text-xs text-muted-foreground">
                  {l('Фильтр «Promo» показывает получателей рекламы, поэтому тип — promo. Для сообщения другого типа выберите другой канал доставки.', 'The «Promo» filter lists who may receive promo, so the type is promo. For another type, choose another delivery channel.', 'Filtrs «Promo» rāda reklāmas saņēmējus, tāpēc tips ir promo. Cita tipa ziņai izvēlieties citu piegādes kanālu.')}
                </p>
              )}
            </div>

            {/* Link */}
            <div>
              <label className="block text-sm font-medium mb-1">
                {t('admin.notifications.form.link')}
              </label>
              <Input
                placeholder={t('admin.notifications.form.linkPlaceholder')}
                value={link}
                onChange={(e) => setLink(e.target.value)}
              />
            </div>

            {/* Channel */}
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div>
                <p className="text-sm font-medium">{l('Вложения', 'Attachments', 'Pielikumi')} ({attachments.length}/3)</p>
                <p className="text-xs text-muted-foreground">
                  {l(
                    'PDF или изображения · до 10 MB каждый, до 20 MB суммарно',
                    'PDF or images · up to 10 MB each, 20 MB total',
                    'PDF vai attēli · līdz 10 MB katram, kopā līdz 20 MB'
                  )}
                </p>
              </div>
              <input type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={uploading || attachments.length >= 3} onChange={(event) => void handleAttachmentUpload(event.target.files)} className="block w-full text-xs" />
              {attachments.map((file) => <div key={file.path} className="flex items-center justify-between gap-2 rounded bg-muted px-2 py-1 text-xs"><span className="truncate">📎 {file.name}</span><button type="button" onClick={() => setAttachments((items) => items.filter((item) => item.path !== file.path))}>×</button></div>)}
            </div>

            {/* Validation errors */}
            {errors.length > 0 && (
              <div className="rounded-md border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-900/30 px-4 py-3 space-y-1">
                {errors.map((err, i) => (
                  <p key={i} className="text-sm text-red-800 dark:text-red-200">{err}</p>
                ))}
              </div>
            )}

            {/* Send error */}
            {sendError && (
              <div className="rounded-md border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-900/30 px-4 py-3 text-sm text-red-800 dark:text-red-200">
                {sendError}
              </div>
            )}

            {/* Result */}
            {result && (
              <div className="rounded-md border border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/30 px-4 py-3 space-y-1">
                {result.selected !== undefined && (
                  <p className="text-sm text-green-800 dark:text-green-200">
                    {l(
                      `Выбрано: ${result.selected}; в кабинет: ${result.appDelivered ?? 0}; email запланировано: ${result.emailsPlanned ?? 0}`,
                      `Selected: ${result.selected}; in account: ${result.appDelivered ?? 0}; emails planned: ${result.emailsPlanned ?? 0}`,
                      `Izvēlēti: ${result.selected}; kontā: ${result.appDelivered ?? 0}; e-pasti plānoti: ${result.emailsPlanned ?? 0}`,
                    )}
                  </p>
                )}
                {result.emailExcluded && (Object.entries(result.emailExcluded) as [EmailExclusion, number][]).some(([, n]) => n > 0) && (
                  <p className="text-sm text-yellow-800 dark:text-yellow-200">
                    {l('Без email', 'No email', 'Bez e-pasta')}: {(Object.entries(result.emailExcluded) as [EmailExclusion, number][]).filter(([, n]) => n > 0).map(([reason, n]) => `${emailReasonText(reason)} — ${n}`).join('; ')}
                  </p>
                )}
                {(result.ineligibleSkipped ?? 0) > 0 && (
                  <p className="text-sm text-yellow-800 dark:text-yellow-200">
                    {l(`Не являются активными клиентами: ${result.ineligibleSkipped}`, `Not active customers: ${result.ineligibleSkipped}`, `Nav aktīvi klienti: ${result.ineligibleSkipped}`)}
                  </p>
                )}
                {((result.emailsStoppedAtSend?.opted_out ?? 0) + (result.emailsStoppedAtSend?.no_consent ?? 0)) > 0 && (
                  <p className="text-sm font-medium text-red-700 dark:text-red-300">
                    {l(
                      `Остановлено при отправке (отписка или отзыв согласия во время рассылки): ${(result.emailsStoppedAtSend?.opted_out ?? 0) + (result.emailsStoppedAtSend?.no_consent ?? 0)}`,
                      `Stopped at send time (opt-out or consent withdrawn during the send): ${(result.emailsStoppedAtSend?.opted_out ?? 0) + (result.emailsStoppedAtSend?.no_consent ?? 0)}`,
                      `Apturēti sūtīšanas brīdī (atteikums vai atsaukta piekrišana sūtīšanas laikā): ${(result.emailsStoppedAtSend?.opted_out ?? 0) + (result.emailsStoppedAtSend?.no_consent ?? 0)}`,
                    )}
                  </p>
                )}
                {result.emailsSent !== undefined && (
                  <p className="text-sm text-green-800 dark:text-green-200">
                    {t('admin.notifications.resultEmailsSent', undefined, { count: result.emailsSent })}
                  </p>
                )}
                {result.emailsFailed !== undefined && result.emailsFailed > 0 && (
                  <p className="text-sm text-yellow-800 dark:text-yellow-200">
                    {t('admin.notifications.resultEmailsFailed', undefined, { count: result.emailsFailed })}
                  </p>
                )}
              </div>
            )}

            {/* Send button */}
            <Button
              onClick={handleSend}
              disabled={sending || uploading || selectedIds.size === 0 || selectedIds.size > 500}
              className="w-full"
            >
              {sending
                ? t('admin.notifications.form.sending')
                : t('admin.notifications.form.send')}
            </Button>
          </section>
        </div>
    </main>
  )
}
