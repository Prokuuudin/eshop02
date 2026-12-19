import type { Language } from '@/data/translations'
import type { CartItem } from '@/lib/cart-store'
import { localizeVariantLabel } from '@/lib/variant-group-label'

type Translate = (key: string, fallback?: string) => string

export function getLocalizedCartItemTitle(
  item: Pick<CartItem, 'id' | 'titleKey' | 'title' | 'titleEn' | 'titleLv'>,
  language: Language,
  t: Translate
): string {
  if (language === 'en' && item.titleEn) return item.titleEn
  if (language === 'lv' && item.titleLv) return item.titleLv
  return t(item.titleKey ?? `products.${item.id}.title`, item.title)
}

/** Title with the chosen options: names the controls of one line among several options of a product. */
export function getLocalizedCartLineName(
  item: Parameters<typeof getLocalizedCartItemTitle>[0] & Pick<CartItem, 'variantLabel'>,
  language: Language,
  t: Translate
): string {
  const title = getLocalizedCartItemTitle(item, language, t)
  return item.variantLabel ? `${title}, ${localizeVariantLabel(item.variantLabel, language)}` : title
}
