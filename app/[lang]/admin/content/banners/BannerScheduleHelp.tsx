import React from 'react'
import { ChevronDown, Info } from 'lucide-react'

type Props = { l: (ru: string, en: string, lv: string) => string }

/** Collapsed by default, like the help in the promotions section. */
export default function BannerScheduleHelp({ l }: Props): React.ReactElement {
  const items: Array<[string, string]> = [
    [
      l('Как запланировать показ', 'Scheduling a banner', 'Kā ieplānot rādīšanu'),
      l(
        'В форме баннера укажите «Начало показа» и при необходимости «Окончание показа» по времени Риги и сохраните. Баннер появится и исчезнет сам. Главная и каталог меняются в заданную минуту, ссылка-промо в подвале — в течение 10 минут.',
        'In the banner form set the "Display start" and, if needed, the "Display end" in Riga time, then save. The banner appears and disappears on its own. The homepage and catalog change at the set minute; the footer promo link within 10 minutes.',
        'Banera formā norādiet "Rādīšanas sākums" un, ja vajag, "Rādīšanas beigas" pēc Rīgas laika un saglabājiet. Baneris parādīsies un pazudīs pats. Sākumlapa un katalogs mainās norādītajā minūtē, kājenes promo saite — 10 minūšu laikā.',
      ),
    ],
    [
      l('Автоматическая смена баннеров', 'Automatic banner change', 'Automātiska baneru maiņa'),
      l(
        'Задайте текущему баннеру окончание, а следующему — начало в ту же минуту и поместите их в одну группу. Окончание в период не входит, поэтому баннеры сменяют друг друга без паузы и без наложения.',
        'Give the current banner an end and the next one a start at the same minute, in the same group. The end is not part of the period, so the banners replace each other with no gap and no overlap.',
        'Pašreizējam banerim norādiet beigas, bet nākamajam — sākumu tajā pašā minūtē, vienā grupā. Beigas periodā neietilpst, tāpēc baneri nomaina viens otru bez pārtraukuma un bez pārklāšanās.',
      ),
    ],
    [
      l('Бессрочный показ', 'Showing without limits', 'Rādīšana bez termiņa'),
      l(
        'Оставьте поля пустыми или нажмите «Очистить — без ограничения». Без начала баннер показывается сразу, без окончания — пока его не отключат.',
        'Leave the fields empty or click "Clear — no limit". Without a start the banner shows at once, without an end until it is switched off.',
        'Atstājiet laukus tukšus vai nospiediet "Notīrīt — bez ierobežojuma". Bez sākuma baneris tiek rādīts uzreiz, bez beigām — līdz to atspējo.',
      ),
    ],
    [
      l('Пересечение периодов', 'Overlapping periods', 'Periodu pārklāšanās'),
      l(
        'Все активные в этот момент баннеры показываются одновременно: в своих группах, в порядке списка (стрелки ▲/▼), в карусели — отдельными слайдами.',
        'All banners active at the moment are shown together: in their groups, in list order (▲/▼ arrows), as separate slides in a carousel.',
        'Visi šobrīd aktīvie baneri tiek rādīti vienlaikus: savās grupās, saraksta secībā (bultiņas ▲/▼), karuselī — kā atsevišķi slaidi.',
      ),
    ],
    [
      l('Досрочное отключение', 'Switching off early', 'Atspējošana pirms termiņa'),
      l(
        'Нажмите «Отключить» в списке или выберите «Активен: Нет». Отключение важнее дат: баннер не показывается, сроки сохраняются. «Включить» вернёт показ по расписанию.',
        'Click "Disable" in the list or choose "Active: No". Switching off wins over the dates: the banner is hidden and its period is kept. "Enable" returns it to its schedule.',
        'Sarakstā nospiediet "Atspējot" vai izvēlieties "Aktīvs: Nē". Atspējošana ir svarīgāka par datumiem: baneris netiek rādīts, termiņi saglabājas. "Iespējot" atjauno rādīšanu pēc grafika.',
      ),
    ],
    [
      l('Повторное использование', 'Reusing a banner', 'Atkārtota izmantošana'),
      l(
        'Завершённый баннер остаётся в списке до удаления. Откройте его, задайте новые даты или очистите окончание и сохраните — статус пересчитается сам.',
        'A completed banner stays in the list until deleted. Open it, set new dates or clear the end, and save — the status updates by itself.',
        'Pabeigts baneris paliek sarakstā līdz dzēšanai. Atveriet to, norādiet jaunus datumus vai notīriet beigas un saglabājiet — statuss pārrēķināsies pats.',
      ),
    ],
    [
      l('Перевод часов', 'Clock changes', 'Pulksteņa maiņa'),
      l(
        'Весной час с 03:00 до 04:00 пропускается — такое время выбрать нельзя. Осенью час с 03:00 до 04:00 повторяется — выберите первое или второе вхождение.',
        'In spring the hour from 03:00 to 04:00 is skipped and cannot be chosen. In autumn the hour from 03:00 to 04:00 repeats; choose the first or second occurrence.',
        'Pavasarī stunda no 03:00 līdz 04:00 tiek izlaista, to izvēlēties nevar. Rudenī stunda no 03:00 līdz 04:00 atkārtojas — izvēlieties pirmo vai otro reizi.',
      ),
    ],
  ]
  return (
    <details className="banner-schedule-help group rounded-lg border border-border bg-muted/40 text-sm">
      <summary className="banner-schedule-help__summary flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-3 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">{l('Как работает планирование баннеров', 'How banner scheduling works', 'Kā darbojas baneru plānošana')}</span>
        <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <dl className="banner-schedule-help__list grid gap-3 border-t border-border px-4 py-3 text-muted-foreground sm:grid-cols-2">
        {items.map(([term, text]) => (
          <div key={term} className="banner-schedule-help__item">
            <dt className="font-medium text-foreground">{term}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}
