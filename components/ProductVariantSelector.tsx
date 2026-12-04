'use client'

import { Hint } from '@/components/ui/tooltip';
import React from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { VariantGroup, VariantOption, SelectedVariant, Product } from '@/data/products'
import { getLinkedVariantGroup, isVariantOptionAvailable } from '@/lib/product-variants'
import { useTranslation } from '@/lib/use-translation'
import { formatEuro } from '@/lib/utils'
import { localizeVariantGroupName } from '@/lib/variant-group-label'

type ProductVariantSelectorProps = {
  groups: VariantGroup[]
  selected: SelectedVariant[]
  onChange: (next: SelectedVariant[]) => void
  /** Stock products of the linked group's shades; set only when the product has a linked group. */
  offers?: Product[]
}

function PriceAdjustmentLabel({ adjustment, locale }: { adjustment?: number; locale: string }) {
  if (!adjustment) return null
  const sign = adjustment > 0 ? '+' : '−'
  return (
    <span className={`text-xs whitespace-nowrap ${adjustment > 0 ? 'text-muted-foreground' : 'text-green-700 dark:text-green-400'}`}>
      {sign}{formatEuro(Math.abs(adjustment), locale)}
    </span>
  )
}

function ImageSquaresGroup({
  group,
  groupLabel,
  currentValue,
  locale,
  onSelect,
  isAvailable,
  unavailableLabel,
}: {
  group: VariantGroup
  groupLabel: string
  currentValue?: string
  locale: string
  onSelect: (option: VariantOption) => void
  /** Linked group only: whether a shade can be chosen. Legacy options are always available. */
  isAvailable?: (option: VariantOption) => boolean
  unavailableLabel: string
}) {
  return (
    <div className="product-variant-selector__squares flex flex-wrap gap-2" role="radiogroup" aria-label={groupLabel}>
      {group.options.map((option) => {
        const isSelected = option.value === currentValue
        const unavailable = isAvailable ? !isAvailable(option) : false
        return (
          <Hint content={unavailable ? `${option.value} — ${unavailableLabel}` : option.value} key={option.value}><button
            type="button"
            role="radio"
            aria-checked={isSelected}
            onClick={() => onSelect(option)}
            {...(unavailable ? { disabled: true, 'aria-disabled': true } : {})}
            className={`product-variant-selector__square flex flex-col items-center gap-1 p-1.5 rounded-lg border transition-colors ${
              isSelected
                ? 'border-primary ring-2 ring-primary bg-primary/5'
                : 'border-border bg-card hover:border-primary/50'
            }${unavailable ? ' product-variant-selector__square--unavailable opacity-40 cursor-not-allowed hover:border-border' : ''}`}
          >
            {option.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={option.image}
                alt={option.value}
                loading="lazy"
                onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
                className="w-14 h-14 object-contain rounded"
              />
            ) : (
              <span className="w-14 h-14 flex items-center justify-center text-xs text-muted-foreground">
                {option.value}
              </span>
            )}
            <span className={`text-xs font-medium text-foreground max-w-16 truncate${unavailable ? ' line-through' : ''}`}>{option.value}</span>
            {unavailable && (
              <span className="product-variant-selector__square-status max-w-16 text-center text-[10px] leading-tight text-muted-foreground">
                {unavailableLabel}
              </span>
            )}
            {isAvailable ? null : <PriceAdjustmentLabel adjustment={option.priceAdjustment} locale={locale} />}
          </button></Hint>
        )
      })}
    </div>
  )
}

export function ProductVariantSelector({ groups, selected, onChange, offers }: ProductVariantSelectorProps): React.JSX.Element {
  const { t, language } = useTranslation()
  const locale = language === 'ru' ? 'ru-RU' : language === 'lv' ? 'lv-LV' : 'en-US'
  // Shades of the linked group are stock products: one without a sellable child in stock is shown
  // as unavailable and cannot be chosen; linked shades never carry a price adjustment.
  const linkedGroup = offers ? getLinkedVariantGroup(groups) : undefined
  const isAvailable = (option: VariantOption) => isVariantOptionAvailable(option, offers)
  const unavailableLabel = t('product.variantUnavailable')

  const handleSelect = (group: VariantGroup, option: VariantOption | undefined, value: string) => {
    if (group === linkedGroup) {
      if (!option || !isAvailable(option)) return
      onChange([...selected.filter((s) => s.groupName !== group.name), { groupName: group.name, value }])
      return
    }
    const next = selected.filter((s) => s.groupName !== group.name)
    next.push({ groupName: group.name, value, priceAdjustment: option?.priceAdjustment })
    onChange(next)
  }

  return (
    <div className="product-variant-selector flex flex-col gap-3 my-3">
      {groups.map((group) => {
        const currentValue = selected.find((s) => s.groupName === group.name)?.value
        const asSquares = group.displayType === 'imageSquares'
        const isLinked = group === linkedGroup
        return (
          <div key={group.name} className="flex flex-col gap-1">
            <label className="text-sm font-medium text-foreground">
              {localizeVariantGroupName(group.name, language)}
              {group.required && <span className="text-red-600 ml-1">*</span>}
              {asSquares && currentValue && (
                <span className="ml-2 text-muted-foreground font-normal">{currentValue}</span>
              )}
            </label>
            {asSquares ? (
              <ImageSquaresGroup
                group={group}
                groupLabel={localizeVariantGroupName(group.name, language)}
                currentValue={currentValue}
                locale={locale}
                onSelect={(option) => handleSelect(group, option, option.value)}
                isAvailable={isLinked ? isAvailable : undefined}
                unavailableLabel={unavailableLabel}
              />
            ) : (
              <Select
                value={currentValue}
                onValueChange={(value) =>
                  handleSelect(group, group.options.find((o) => o.value === value), value)
                }
              >
                <SelectTrigger className="w-full bg-card border-border text-foreground">
                  <SelectValue placeholder={t('product.selectVariantRequired')} />
                </SelectTrigger>
                <SelectContent>
                  {group.options.map((option) => {
                    const unavailable = isLinked && !isAvailable(option)
                    return (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      disabled={unavailable}
                      className={unavailable ? 'product-variant-selector__option--unavailable' : undefined}
                    >
                      <span className="flex items-center gap-2">
                        {option.image && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={option.image}
                            alt=""
                            loading="lazy"
                            onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
                            className="w-6 h-6 object-contain rounded shrink-0"
                          />
                        )}
                        <span>{option.value}</span>
                        {isLinked ? null : <PriceAdjustmentLabel adjustment={option.priceAdjustment} locale={locale} />}
                        {unavailable && <span className="text-xs text-muted-foreground">{unavailableLabel}</span>}
                      </span>
                    </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            )}
          </div>
        )
      })}
    </div>
  )
}
