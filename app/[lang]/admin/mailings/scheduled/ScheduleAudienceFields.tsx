'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAdminLocale } from '@/lib/use-admin-locale'
import type { ScheduledAudience } from '@/lib/mailings/scheduled-input'
import { jsonBody, scheduleRequest } from './model'

const SEGMENTS = ['all', 'vip', 'regular', 'new', 'inactive'] as const
type Row = { id: string; label: string }

function FixedRecipients({ subscriptions, ids, onChange, disabled }: {
  subscriptions: boolean; ids: string[]; onChange: (ids: string[]) => void; disabled: boolean
}): React.ReactElement {
  const { l } = useAdminLocale()
  const id = useId()
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [searched, setSearched] = useState(false)
  async function load(append: boolean) {
    const term = append ? query : search.trim()
    setLoading(true)
    setError(false)
    try {
      if (subscriptions) {
        const response = await scheduleRequest<{ subscriptions: { id: string; emailMask: string }[]; next: string | null }>('/subscriptions',
          jsonBody('POST', { search: term, ...(append && next ? { after: next } : {}) }))
        const results = response.subscriptions.map(row => ({ id: row.id, label: row.emailMask }))
        setRows(old => append ? [...old, ...results] : results)
        setNext(response.next)
      } else {
        const skip = append && next ? next : '0'
        const params = new URLSearchParams({ search: term, skip, take: '50' })
        const res = await fetch('/api/admin/notifications/recipients?' + params, { cache: 'no-store' })
        if (!res.ok) throw new Error('recipient_lookup_failed')
        const response = await res.json() as { users: { id: string; email: string; name: string | null }[]; total: number }
        const offset = Number(skip) + response.users.length
        const results = response.users.map(row => ({ id: row.id, label: row.name ? row.name + ' · ' + row.email : row.email }))
        setRows(old => append ? [...old, ...results] : results)
        setNext(offset < response.total ? String(offset) : null)
      }
      setQuery(term)
      setSearched(true)
    } catch { setError(true) } finally { setLoading(false) }
  }
  return <div className="space-y-2">
    <label htmlFor={id} className="block text-sm">{l('Поиск получателей', 'Find recipients', 'Meklēt saņēmējus')}</label>
    <div className="flex flex-wrap gap-2">
      <Input id={id} className="min-w-0 flex-1" value={search} maxLength={320} disabled={disabled || loading}
        onChange={event => setSearch(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); void load(false) }
        }} />
      <Button type="button" variant="outline" disabled={disabled || loading} onClick={() => void load(false)}>{l('Найти', 'Search', 'Meklēt')}</Button>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-sm">{l('Выбрано', 'Selected', 'Atlasīti')} {ids.length} / 500</p>
      <Button type="button" size="sm" variant="ghost" disabled={disabled || !ids.length} onClick={() => onChange([])}>{l('Очистить выбор', 'Clear selection', 'Notīrīt atlasi')}</Button>
    </div>
    {loading && <p role="status">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>}
    {error && <p role="alert" className="text-destructive">{l('Не удалось загрузить получателей.', 'Could not load recipients.', 'Neizdevās ielādēt saņēmējus.')}</p>}
    {searched && !rows.length && !error && !loading && <p>{l('Ничего не найдено.', 'No results.', 'Nekas nav atrasts.')}</p>}
    {!!rows.length && <ul className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2 text-sm">{rows.map(row => (
      <li key={row.id}><label className="flex items-start gap-2 break-all">
        <input type="checkbox" className="mt-1" checked={ids.includes(row.id)} disabled={disabled || (!ids.includes(row.id) && ids.length >= 500)}
          onChange={e => onChange(e.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} />
        {row.label}
      </label></li>
    ))}</ul>}
    {next && <Button type="button" size="sm" variant="outline" disabled={disabled || loading} onClick={() => void load(true)}>{l('Ещё', 'Load more', 'Ielādēt vēl')}</Button>}
    <p className="text-xs text-muted-foreground">{subscriptions
      ? l('Выбор привязан к конкретной подписке.', 'Selection is tied to the exact subscription.', 'Atlase ir piesaistīta konkrētajam abonementam.')
      : l('Используется актуальный email выбранного аккаунта.', 'Each selected account uses its current email.', 'Katram atlasītajam kontam izmanto tā pašreizējo e-pastu.')}</p>
  </div>
}

export function ScheduleAudienceFields({ audience, onChange, disabled }: {
  audience: ScheduledAudience; onChange: (value: ScheduledAudience) => void; disabled: boolean
}): React.ReactElement {
  const { l } = useAdminLocale()
  const id = useId()
  const choices: { value: ScheduledAudience; label: string }[] = audience.kind.startsWith('accounts_') ? [
    { value: { kind: 'accounts_manual', ids: [] }, label: l('Выбранные аккаунты', 'Selected accounts', 'Atlasītie konti') },
    { value: { kind: 'accounts_all' }, label: l('Все подходящие аккаунты', 'All eligible accounts', 'Visi piemērotie konti') },
    { value: { kind: 'accounts_segment', segment: 'all' }, label: l('Сегмент аккаунтов', 'Account segment', 'Kontu segments') },
  ] : [
    { value: { kind: 'broadcast_list', list: 'marketing_all' }, label: l('Вся рекламная аудитория', 'All eligible marketing recipients', 'Visi piemērotie reklāmas saņēmēji') },
    { value: { kind: 'broadcast_list', list: 'subscribers_no_account' }, label: l('Подписчики без аккаунта', 'Subscribers without an account', 'Abonenti bez konta') },
    { value: { kind: 'broadcast_segment', segment: 'all' }, label: l('Сегмент покупателей', 'Customer segment', 'Pircēju segments') },
    { value: { kind: 'subscribers_manual', ids: [] }, label: l('Выбранные подписки без аккаунта', 'Selected subscriptions without an account', 'Atlasītie abonementi bez konta') },
  ]
  function key(value: ScheduledAudience) { return value.kind === 'broadcast_list' ? value.list : value.kind }
  const labels = {
    all: l('Все покупатели с заказами', 'All customers with orders', 'Visi pircēji ar pasūtījumiem'),
    vip: 'VIP', regular: l('Постоянные', 'Regular', 'Pastāvīgie'), new: l('Новые', 'New', 'Jaunie'),
    inactive: l('Неактивные', 'Inactive', 'Neaktīvie'),
  }
  return <div className="space-y-2">
    <label htmlFor={id} className="block text-sm font-medium">{l('Аудитория расписания', 'Scheduled audience', 'Ieplānotā auditorija')}</label>
    <select id={id} disabled={disabled} className="w-full rounded-md border bg-background p-2 text-sm sm:max-w-sm" value={key(audience)}
      onChange={e => { const selected = choices.find(choice => key(choice.value) === e.target.value); if (selected) onChange(selected.value) }}>
      {choices.map(({ value, label }) => <option key={key(value)} value={key(value)}>{label}</option>)}
    </select>
    {(audience.kind === 'accounts_segment' || audience.kind === 'broadcast_segment') && <select
      aria-label={l('Сегмент', 'Segment', 'Segments')} disabled={disabled} value={audience.segment}
      className="block w-full rounded-md border bg-background p-2 text-sm sm:max-w-sm"
      onChange={e => { const segment = SEGMENTS.find(value => value === e.target.value); if (segment) onChange({ ...audience, segment }) }}>
      {SEGMENTS.map(segment => <option key={segment} value={segment}>{labels[segment]}</option>)}
    </select>}
    {(audience.kind === 'accounts_manual' || audience.kind === 'subscribers_manual') && <FixedRecipients key={audience.kind}
      subscriptions={audience.kind === 'subscribers_manual'} ids={audience.ids} disabled={disabled}
      onChange={ids => onChange({ ...audience, ids })} />}
  </div>
}
