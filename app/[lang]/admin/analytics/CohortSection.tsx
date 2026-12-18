import { useEffect, useState } from 'react'
import { monthLabel, retentionColor, Empty, LoadError } from './analytics-shared'
import type { ReactElement } from 'react'
import { useAdminLocale } from '@/lib/use-admin-locale'
import { ChevronDown } from 'lucide-react'
import type { Cohorts, Retention } from '@/lib/admin/analytics-metrics'

const COHORT_EXPLANATION_STORAGE_KEY = 'admin-analytics-cohort-explanation-open'

export default function CohortSection(): ReactElement {
  const { l, locale } = useAdminLocale()
  const [showPct, setShowPct] = useState(true)
  const [loaded, setLoaded] = useState<Cohorts | null>(null)
  const [error, setError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [months, setMonths] = useState(12)
  const [urlReady, setUrlReady] = useState(false)
  const [explanationOpen, setExplanationOpen] = useState(true)

  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setExplanationOpen(window.localStorage.getItem(COHORT_EXPLANATION_STORAGE_KEY) !== 'false')
    })
    return () => { cancelled = true }
  }, [])

  const toggleExplanation = () => {
    setExplanationOpen((open) => {
      const next = !open
      window.localStorage.setItem(COHORT_EXPLANATION_STORAGE_KEY, String(next))
      return next
    })
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const urlMonths = Number(params.get('cohortMonths'))
    queueMicrotask(() => {
      if ([6, 12, 24, 36].includes(urlMonths)) setMonths(urlMonths)
      setShowPct(params.get('cohortMode') !== 'count')
      setUrlReady(true)
    })
  }, [])

  useEffect(() => {
    if (!urlReady) return
    const url = new URL(window.location.href)
    url.searchParams.set('cohortMonths', String(months))
    if (showPct) url.searchParams.delete('cohortMode'); else url.searchParams.set('cohortMode', 'count')
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }, [months, showPct, urlReady])

  useEffect(() => {
    const controller = new AbortController()
    if (!urlReady) return () => controller.abort()
    fetch(`/api/admin/analytics/cohorts?months=${months}`, { signal: controller.signal, cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`status_${res.status}`))))
      .then((json: Cohorts) => { setLoaded(json); setError(false) })
      .catch((e) => { if ((e as Error).name !== 'AbortError') setError(true) })
    return () => controller.abort()
  }, [months, reloadKey, urlReady])

  if (error) {
    return <LoadError text={l('Не удалось загрузить когортный анализ.', 'Failed to load cohort analysis.', 'Neizdevās ielādēt kohortu analīzi.')} retryLabel={l('Повторить', 'Retry', 'Mēģināt vēlreiz')} onRetry={() => { setLoaded(null); setError(false); setReloadKey((key) => key + 1) }} />
  }
  if (loaded === null) {
    return <Empty text={l('Загрузка…', 'Loading…', 'Ielāde…')} />
  }

  const { cohorts, summary } = loaded
  const offsets = Array.from({ length: cohorts[0]?.cells.length ?? 0 }, (_, i) => i)
  const { growth } = summary
  const retentionCard = (label: string, { rate, returned, buyers }: Retention) => ({
    label,
    value: rate === null ? '—' : `${rate}%`,
    sub: rate === null
      ? l('Нет данных: этот месяц ещё не завершился ни у одной когорты', 'No data: no cohort has completed this month yet', 'Nav datu: šis mēnesis vēl nav beidzies nevienai kohortai')
      : l(`Вернулись ${returned} из ${buyers}`, `${returned} of ${buyers} returned`, `Atgriezās ${returned} no ${buyers}`),
  })
  const cards = [
    retentionCard('M+1', summary.m1),
    retentionCard('M+3', summary.m3),
    retentionCard('M+6', summary.m6),
    {
      label: l('Рост когорты', 'Cohort growth', 'Kohortas pieaugums'),
      value: growth.rate === null ? '—' : `${growth.rate > 0 ? '+' : ''}${growth.rate}%`,
      sub: growth.rate === null
        ? l('Нет данных: нужны два полных месяца продаж подряд', 'No data: two full consecutive months of sales are needed', 'Nav datu: vajadzīgi divi pilni pārdošanas mēneši pēc kārtas')
        : `${monthLabel(growth.previousMonth, locale)}: ${growth.previous} → ${monthLabel(growth.latestMonth, locale)}: ${growth.latest}`,
    },
  ]

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((card) => (
          <div key={card.label} className="rounded-xl border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">{card.label}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums">{card.value}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{card.sub}</p>
          </div>
        ))}
      </div>
      <div className="rounded-lg border border-border bg-muted/40 text-sm text-foreground">
        <button type="button" onClick={toggleExplanation} aria-expanded={explanationOpen} className="group flex w-full items-baseline gap-2 px-4 py-3 text-left">
          <span className="text-sm font-semibold leading-5">{l('Как читать когортный анализ', 'How to read cohort analysis', 'Kā lasīt kohortu analīzi')}</span>
          <span className="text-xs font-medium leading-5 text-primary underline-offset-4 group-hover:underline">
            {explanationOpen
              ? l('Свернуть пояснения', 'Hide explanation', 'Paslēpt skaidrojumu')
              : l('Показать пояснения', 'Show explanation', 'Rādīt skaidrojumu')}
          </span>
          <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 self-center text-primary transition-transform ${explanationOpen ? 'rotate-180' : ''}`} />
        </button>
        {explanationOpen && <div className="space-y-2 border-t border-border px-4 pb-4 pt-3 text-muted-foreground">
          <p>{l(
            'Когорта — это покупатели, чей первый оплаченный заказ в Hairshop Pro пришёлся на один месяц. Каждая строка показывает отдельную когорту, а число «Покупателей» — сколько новых покупателей в неё вошло. Покупки в старом магазине, неоплаченные и отменённые заказы не учитываются. Покупатель определяется по аккаунту, заказ без аккаунта — по email.',
            'A cohort is a group of buyers whose first paid Hairshop Pro order falls in the same month. Each row represents one cohort, and “Buyers” is the number of new buyers in it. Purchases in the old shop, unpaid and cancelled orders are not counted. A buyer is identified by account, an order without an account by email.',
            'Kohorta ir pircēji, kuru pirmais apmaksātais Hairshop Pro pasūtījums veikts vienā mēnesī. Katra rinda rāda atsevišķu kohortu, bet “Pircēji” — tajā iekļauto jauno pircēju skaitu. Pirkumi vecajā veikalā, neapmaksāti un atcelti pasūtījumi netiek ņemti vērā. Pircēju nosaka pēc konta, pasūtījumu bez konta — pēc e-pasta.'
          )}</p>
          <p>{l(
            'M+0 — месяц первой покупки, M+1 — следующий месяц, M+3 — третий месяц после первой покупки. Процент показывает, какая доля исходной когорты снова купила в этом месяце. Переключатель «#» показывает количество таких покупателей вместо процента.',
            'M+0 is the first-purchase month, M+1 is the following month, and M+3 is the third month after the first purchase. The percentage shows how much of the original cohort purchased again that month. The “#” view shows the number of buyers instead of a percentage.',
            'M+0 ir pirmā pirkuma mēnesis, M+1 — nākamais mēnesis, bet M+3 — trešais mēnesis pēc pirmā pirkuma. Procenti rāda, kāda sākotnējās kohortas daļa šajā mēnesī iepirkās atkārtoti. Skats “#” procentu vietā rāda pircēju skaitu.'
          )}</p>
          <p>{l(
            'Чем насыщеннее зелёный цвет, тем выше повторные покупки. Сравнивайте одинаковые столбцы у разных когорт: например, M+3 показывает, улучшается ли удержание через три месяца. «0%» — никто из когорты не купил в этом месяце, «·» — месяц ещё не наступил, «*» — месяц не завершён и число может вырасти, «—» — новых покупателей не было.',
            'A stronger green color means more repeat purchases. Compare the same column across cohorts: for example, M+3 shows whether three-month retention is improving. “0%” means nobody in the cohort bought that month, “·” that the month has not come yet, “*” that it is still running and the figure may grow, “—” that there were no new buyers.',
            'Jo piesātinātāka zaļā krāsa, jo vairāk atkārtotu pirkumu. Salīdziniet vienu un to pašu kolonnu dažādām kohortām: piemēram, M+3 rāda, vai trīs mēnešu noturēšana uzlabojas. “0%” nozīmē, ka neviens no kohortas tajā mēnesī nepirka, “·” — mēnesis vēl nav pienācis, “*” — mēnesis nav beidzies un skaitlis var pieaugt, “—” — jaunu pircēju nebija.'
          )}</p>
          <p>{l(
            'Верхние показатели M+1, M+3 и M+6 показывают удержание через 1, 3 и 6 месяцев по когортам, у которых этот месяц завершился. «Рост когорты» сравнивает число новых покупателей в двух последних завершённых месяцах. Текущий месяц в эти показатели не входит. Выбранный период определяет количество когорт и доступных столбцов M+.',
            'The M+1, M+3 and M+6 cards show retention after 1, 3 and 6 months for the cohorts that have completed that month. “Cohort growth” compares new buyers in the latest two completed months. The current month is not included. The selected period determines the number of cohorts and available M+ columns.',
            'M+1, M+3 un M+6 kartītes rāda noturēšanu pēc 1, 3 un 6 mēnešiem kohortām, kurām šis mēnesis ir beidzies. “Kohortas pieaugums” salīdzina jauno pircēju skaitu pēdējos divos pabeigtajos mēnešos. Pašreizējais mēnesis šajos rādītājos neietilpst. Izvēlētais periods nosaka kohortu skaitu un pieejamās M+ kolonnas.'
          )}</p>
        </div>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
            {l('Строки — месяц первого оплаченного заказа в Hairshop Pro. Столбцы — месяцы с этого момента.', 'Rows show the month of the first paid Hairshop Pro order. Columns show months since then.', 'Rindās ir pirmā apmaksātā Hairshop Pro pasūtījuma mēnesis. Kolonnās — mēneši kopš tā.')}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {l('* — месяц ещё не завершён, в показатели выше не входит', '* — the month is still running and is not in the figures above', '* — mēnesis vēl nav beidzies un augšējos rādītājos neietilpst')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted-foreground" htmlFor="cohort-months">{l('Период', 'Period', 'Periods')}</label>
          <select id="cohort-months" value={months} onChange={(event) => { setMonths(Number(event.target.value)); setLoaded(null) }} className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm">
            {[6, 12, 24, 36].map((value) => <option key={value} value={value}>{value} {l('мес.', 'months', 'mēn.')}</option>)}
          </select>
        <div className="flex rounded-lg border border-border p-0.5">
          {(['pct', 'count'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setShowPct(m === 'pct')}
              className={[
                'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                (m === 'pct') === showPct
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-gray-100 dark:hover:bg-gray-800',
              ].join(' ')}
            >
              {m === 'pct' ? '%' : '#'}
            </button>
          ))}
        </div>
        </div>
      </div>

      {cohorts.length === 0 ? (
        <Empty text={l('За выбранный период новых покупателей с оплаченными заказами нет.', 'No new buyers with paid orders in the selected period.', 'Izvēlētajā periodā nav jaunu pircēju ar apmaksātiem pasūtījumiem.')} />
      ) : <div className="overflow-x-auto rounded-xl border border-border">
        <table className="text-xs border-collapse">
          <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-30 [&_th]:border-b [&_th]:border-border [&_th]:bg-muted [&_th]:shadow-sm">
            <tr className="bg-muted">
              <th className="!z-40 left-0 whitespace-nowrap border-r border-border bg-muted px-3 py-2.5 text-left font-medium text-muted-foreground">
                {l('Когорта', 'Cohort', 'Kohorta')}
              </th>
              <th className="px-3 py-2.5 text-center font-medium text-muted-foreground whitespace-nowrap">
                {l('Покупателей', 'Buyers', 'Pircēji')}
              </th>
              {offsets.map((o) => (
                <th key={o} className="px-3 py-2.5 text-center font-medium text-muted-foreground whitespace-nowrap min-w-[64px]">
                  М+{o}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cohorts.map((cohort) => (
              <tr key={cohort.month} className="border-t border-border">
                <td className="px-3 py-2 font-medium text-foreground whitespace-nowrap sticky left-0 bg-card z-10 border-r border-border">
                  {monthLabel(cohort.month, locale)}{!cohort.complete && '*'}
                </td>
                <td className="px-3 py-2 text-center text-muted-foreground font-medium">
                  {cohort.size}{!cohort.complete && '*'}
                </td>
                {offsets.map((offset) => {
                  const cell = cohort.cells[offset]
                  if (!cell) return <td key={offset} className="px-3 py-2 text-center text-gray-300 dark:text-gray-600">·</td>
                  if (cohort.size === 0) return <td key={offset} className="px-3 py-2 text-center text-muted-foreground">—</td>
                  const p = Math.round((cell.count / cohort.size) * 100)
                  return (
                    <td key={offset} className={`px-3 py-2 text-center tabular-nums font-medium ${cell.complete ? retentionColor(p) : 'text-muted-foreground'}`}>
                      {showPct ? `${p}%` : cell.count}{!cell.complete && '*'}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>}

      <div className="flex flex-wrap gap-2 text-xs">
        {[
          { label: '60%+', cls: 'bg-emerald-600' },
          { label: '40–60%', cls: 'bg-emerald-400' },
          { label: '25–40%', cls: 'bg-emerald-200' },
          { label: '10–25%', cls: 'bg-emerald-100' },
          { label: '<10%', cls: 'bg-gray-50 border border-gray-200' },
        ].map((l) => (
          <div key={l.label} className="flex items-center gap-1.5 text-muted-foreground">
            <span className={`inline-block h-3 w-3 rounded-sm ${l.cls}`} />
            {l.label}
          </div>
        ))}
      </div>
    </div>
  )
}
