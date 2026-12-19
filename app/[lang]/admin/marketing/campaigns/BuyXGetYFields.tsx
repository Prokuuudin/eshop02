'use client'

import React from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PromoMultiSelect, type usePromoCatalogOptions } from '@/components/admin/promo/PromoMultiSelect'
import { PromoProductPicker } from '@/components/admin/promo/PromoProductPicker'
import { MAX_APPLICATIONS, MAX_GROUP_PART, type GiftMechanic } from '@/lib/buy-x-get-y'
import { useAdminLocale } from '@/lib/use-admin-locale'

export type BuyXGetYForm = {
  giftMechanic?: GiftMechanic
  buyQuantity?: number
  getQuantity?: number
  maxApplications?: number | null
  targetCategories: string[]
  targetSubcategories: string[]
  targetBrands: string[]
  targetBrandLineIds: string[]
  productIds?: string[]
  excludedProductIds?: string[]
  excludeSaleItems?: boolean
}

const selectCls = 'w-full rounded-md border border-border bg-card text-foreground px-3 py-2 text-sm'

/** Settings of the "buy X, get Y free" campaign type. */
export default function BuyXGetYFields({ form, onChange, selectedProductsOnly, onSelectedProductsOnlyChange, catalogOptions }: {
  form: BuyXGetYForm
  onChange: (patch: Partial<BuyXGetYForm>) => void
  selectedProductsOnly: boolean
  onSelectedProductsOnlyChange: (value: boolean) => void
  catalogOptions: ReturnType<typeof usePromoCatalogOptions>
}): React.ReactElement {
  const { l } = useAdminLocale()
  const buy = form.buyQuantity ?? 0
  const get = form.getQuantity ?? 0
  return (
    <div className="space-y-4 rounded-lg border border-border p-4 sm:col-span-2 lg:col-span-4">
      <p className="text-sm text-muted-foreground">
        {form.giftMechanic === 'same_product'
          ? l(
            `Считается каждый товар отдельно, варианты (оттенок, объём) тоже. Из каждых ${buy + get} одинаковых единиц бесплатно: ${get}.`,
            `Every product is counted on its own, and so is every variant (shade, volume). Out of every ${buy + get} identical units, free: ${get}.`,
            `Katra prece tiek skaitīta atsevišķi, arī varianti (tonis, tilpums). No katrām ${buy + get} vienādām vienībām bez maksas: ${get}.`
          )
          : l(
            `Участвующие товары в корзине сортируются от дорогих к дешёвым и делятся на группы по ${buy + get}. Бесплатно самых дешёвых в каждой полной группе: ${get}.`,
            `Participating cart items are sorted from the most expensive to the cheapest and split into groups of ${buy + get}. Cheapest items free in every complete group: ${get}.`,
            `Iesaistītās preces grozā tiek sakārtotas no dārgākās uz lētāko un sadalītas grupās pa ${buy + get}. Lētākās preces bez maksas katrā pilnā grupā: ${get}.`
          )}
        {' '}
        {l(
          'Покупатель кладёт в корзину все единицы, включая бесплатные. На одну единицу действует только одна акция, акции на разные товары складываются. С промокодом акции не суммируются — применяется более выгодный вариант.',
          'The customer puts all units into the cart, the free ones included. One unit gets only one offer, offers on different products add up. Campaigns do not stack with a promo code — the better option applies.',
          'Pircējs ieliek grozā visas vienības, arī bezmaksas. Vienai vienībai tiek piemērota tikai viena akcija, akcijas dažādām precēm summējas. Ar promo kodu akcijas nesummējas — tiek piemērots izdevīgākais variants.'
        )}
      </p>
      <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label htmlFor="admin-campaign-gift-mechanic" className="space-y-1">
          <span className="text-sm text-muted-foreground">{l('Что получает покупатель', 'What the customer gets', 'Ko saņem pircējs')}</span>
          <Select value={form.giftMechanic ?? 'cheapest'} onValueChange={(value) => onChange({ giftMechanic: value as GiftMechanic })}>
            <SelectTrigger id="admin-campaign-gift-mechanic" className={selectCls}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="cheapest">{l('Самый дешёвый товар бесплатно', 'Cheapest product free', 'Lētākā prece bez maksas')}</SelectItem>
              <SelectItem value="same_product">{l('Такой же товар бесплатно', 'Same product free', 'Tāda pati prece bez maksas')}</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label htmlFor="admin-campaign-buy-quantity" className="space-y-1">
          <span className="text-sm text-muted-foreground">{l('Покупаемых товаров', 'Paid items', 'Pērkamās preces')}</span>
          <Input id="admin-campaign-buy-quantity" type="number" min={1} max={MAX_GROUP_PART} step={1} value={form.buyQuantity || ''}
            onChange={(event) => onChange({ buyQuantity: Number(event.target.value) })} />
        </label>
        <label htmlFor="admin-campaign-get-quantity" className="space-y-1">
          <span className="text-sm text-muted-foreground">{l('Подарочных товаров', 'Free items', 'Dāvanu preces')}</span>
          <Input id="admin-campaign-get-quantity" type="number" min={1} max={MAX_GROUP_PART} step={1} value={form.getQuantity || ''}
            onChange={(event) => onChange({ getQuantity: Number(event.target.value) })} />
        </label>
        <label htmlFor="admin-campaign-max-applications" className="space-y-1">
          <span className="text-sm text-muted-foreground">{l('Максимум повторов в заказе', 'Maximum repeats per order', 'Maksimālais atkārtojumu skaits pasūtījumā')}</span>
          <Input id="admin-campaign-max-applications" type="number" min={1} max={MAX_APPLICATIONS} step={1} value={form.maxApplications ?? ''}
            placeholder={l('Без ограничения', 'No limit', 'Bez ierobežojuma')}
            onChange={(event) => onChange({ maxApplications: event.target.value === '' ? null : Number(event.target.value) })} />
        </label>
        <label htmlFor="admin-campaign-gift-scope" className="space-y-1">
          <span className="text-sm text-muted-foreground">{l('Участвующие товары', 'Participating products', 'Iesaistītās preces')}</span>
          <Select value={selectedProductsOnly ? 'selected' : 'rules'} onValueChange={(value) => onSelectedProductsOnlyChange(value === 'selected')}>
            <SelectTrigger id="admin-campaign-gift-scope" className={selectCls}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="rules">{l('По бренду, линейке или категории', 'By brand, line or category', 'Pēc zīmola, līnijas vai kategorijas')}</SelectItem>
              <SelectItem value="selected">{l('Только выбранные товары', 'Selected products only', 'Tikai izvēlētās preces')}</SelectItem>
            </SelectContent>
          </Select>
        </label>
      </div>
      {selectedProductsOnly ? (
        <PromoProductPicker label={l('Товары, участвующие в акции', 'Participating products', 'Akcijā iesaistītās preces')} selected={form.productIds ?? []} onChange={(productIds) => onChange({ productIds })} />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{l('Заполните хотя бы одно поле. Условия разных полей применяются одновременно.', 'Fill in at least one field. Conditions from different fields apply together.', 'Aizpildiet vismaz vienu lauku. Dažādu lauku nosacījumi tiek piemēroti vienlaikus.')}</p>
          <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
            <PromoMultiSelect label={l('Товарные линейки и серии', 'Product lines and series', 'Produktu līnijas un sērijas')} options={catalogOptions.brandLines} selected={form.targetBrandLineIds} onChange={(targetBrandLineIds) => onChange({ targetBrandLineIds })} placeholder={l('Найти линейку или серию…', 'Find a line or series…', 'Meklēt līniju vai sēriju…')} />
            <PromoMultiSelect label={l('Бренды', 'Brands', 'Zīmoli')} options={catalogOptions.brands} selected={form.targetBrands} onChange={(targetBrands) => onChange({ targetBrands })} placeholder={l('Найти бренд…', 'Find brand…', 'Meklēt zīmolu…')} />
            <PromoMultiSelect label={l('Категории', 'Categories', 'Kategorijas')} options={catalogOptions.categories} selected={form.targetCategories} onChange={(targetCategories) => onChange({ targetCategories })} placeholder={l('Найти категорию…', 'Find category…', 'Meklēt kategoriju…')} />
            <PromoMultiSelect label={l('Подкатегории', 'Subcategories', 'Apakškategorijas')} options={catalogOptions.subcategories} selected={form.targetSubcategories} onChange={(targetSubcategories) => onChange({ targetSubcategories })} placeholder={l('Найти подкатегорию…', 'Find subcategory…', 'Meklēt apakškategoriju…')} />
          </div>
          <PromoProductPicker label={l('Исключённые товары', 'Excluded products', 'Izslēgtās preces')} selected={form.excludedProductIds ?? []} onChange={(excludedProductIds) => onChange({ excludedProductIds })} />
        </>
      )}
      <Checkbox
        checked={form.excludeSaleItems === true}
        onCheckedChange={(excludeSaleItems) => onChange({ excludeSaleItems })}
        label={l('Не применять к товарам с действующей акционной ценой', 'Do not apply to products with an active sale price', 'Nepiemērot precēm ar spēkā esošu akcijas cenu')}
      />
    </div>
  )
}
