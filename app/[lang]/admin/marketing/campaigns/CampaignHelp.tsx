import React from 'react'
import { ChevronDown, Info } from 'lucide-react'

type Props = {
  l: (ru: string, en: string, lv: string) => string
  buyXGetYEnabled: boolean | undefined
}

export default function CampaignHelp({ l, buyXGetYEnabled }: Props): React.ReactElement {
  return (
    <details className="group rounded-lg border border-border bg-muted/40 text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-3 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">{l('Как работают промоакции', 'How promotions work', 'Kā darbojas akcijas')}</span>
        <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <dl className="grid gap-3 border-t border-border px-4 py-3 text-muted-foreground sm:grid-cols-2">
        <div>
          <dt className="font-medium text-foreground">{l('Скидки', 'Discounts', 'Atlaides')}</dt>
          <dd>{l('Укажите процент скидки и участвующие товары по бренду, линейке или категории.', 'Set the discount percentage and participating products by brand, line or category.', 'Norādiet atlaides procentu un iesaistītās preces pēc zīmola, līnijas vai kategorijas.')}</dd>
        </div>
        <div>
          <dt className="font-medium text-foreground">{l('Товар в подарок', 'Buy X, get Y free', 'Prece dāvanā')}</dt>
          <dd>
            {l('Задайте механику 2+1, 3+1 и другие сочетания. Бесплатным становится самый дешёвый товар группы или такой же товар с тем же вариантом. Покупатель добавляет все единицы в корзину.', 'Set up 2+1, 3+1 or other combinations. The cheapest item in the group or the same product and variant is free. The customer adds all units to the cart.', 'Iestatiet 2+1, 3+1 vai citas kombinācijas. Bez maksas ir lētākā prece grupā vai tā pati prece ar tādu pašu variantu. Pircējs grozā ieliek visas vienības.')}
            {buyXGetYEnabled === false && (
              <p className="mt-1 font-medium text-foreground">{l('Сейчас подарочные акции доступны только как неактивные черновики.', 'Gift campaigns are currently available as inactive drafts only.', 'Pašlaik dāvanu akcijas pieejamas tikai kā neaktīvi melnraksti.')}</p>
            )}
            {buyXGetYEnabled === undefined && (
              <p className="mt-1">{l('Доступность подарочных акций пока не подтверждена.', 'Gift campaign availability has not been confirmed yet.', 'Dāvanu akciju pieejamība vēl nav apstiprināta.')}</p>
            )}
          </dd>
        </div>
        <div>
          <dt className="font-medium text-foreground">{l('Планирование', 'Scheduling', 'Plānošana')}</dt>
          <dd>{l('Активные и запланированные акции автоматически действуют с даты начала по дату окончания включительно.', 'Active and scheduled campaigns apply automatically from the start date through the end date, inclusive.', 'Aktīvās un ieplānotās akcijas darbojas automātiski no sākuma līdz beigu datumam ieskaitot.')}</dd>
        </div>
        <div>
          <dt className="font-medium text-foreground">{l('Совместимость', 'Compatibility', 'Savietojamība')}</dt>
          <dd>{l('На одну единицу действует одна акция. Скидки на разные единицы складываются. При использовании промокода применяется более выгодный вариант.', 'One campaign applies to each unit. Discounts on different units add up. When a promo code is used, the better offer applies.', 'Katrai vienībai piemēro vienu akciju. Atlaides dažādām vienībām summējas. Izmantojot promo kodu, piemēro izdevīgāko piedāvājumu.')}</dd>
        </div>
        <div>
          <dt className="font-medium text-foreground">{l('Ограничения', 'Limits', 'Ierobežojumi')}</dt>
          <dd>{l('Укажите минимальную сумму заказа. Для подарков и скидки на второй товар доступны исключения и лимит повторений в заказе.', 'Set a minimum order amount. Gift and second-item campaigns support exclusions and a limit on repeats per order.', 'Norādiet minimālo pasūtījuma summu. Dāvanu un otrās preces akcijām pieejami izņēmumi un atkārtojumu limits pasūtījumā.')}</dd>
        </div>
      </dl>
    </details>
  )
}
