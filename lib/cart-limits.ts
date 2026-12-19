import { buildProductConfigurationKey, isSelectedVariantsInput, parseVariantKey } from '@/lib/product-variants'
import type { SelectedVariant } from '@/data/products'

/** The same envelope for a storefront quote, checkout and partner order. */
export const MAX_PRICED_LINES = 50
export const MAX_LINE_QUANTITY = 1_000
export const MAX_CART_QUANTITY = 10_000
/** Bound the mandatory campaign comparisons as well as the optional search. */
export const MAX_RUNNING_CAMPAIGNS = 128
export const MAX_APPLICABLE_CAMPAIGNS = 32

export class PricingComplexityError extends Error {
  constructor() { super('pricing_too_complex') }
}

type CartLine = { id?: unknown; productId?: unknown; quantity?: unknown; variantKey?: unknown; selectedVariants?: unknown }

/** Quantity bounds for internal resolved lines as well as requests. */
export function isBoundedCart(items: ReadonlyArray<CartLine | null>, partner = false): boolean {
  if (items.length > MAX_PRICED_LINES) return false
  let total = 0
  for (const item of items) {
    if (!item || typeof item !== 'object') return false
    const quantity = Number(item.quantity ?? (partner ? 1 : NaN))
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) return false
    total += quantity
    if (total > MAX_CART_QUANTITY) return false
  }
  return true
}

/** A repeated product/configuration is not a separate line; different configurations are allowed. */
export function isPriceableCart(items: ReadonlyArray<CartLine | null>, source: 'preview' | 'checkout' | 'partner' = 'preview'): boolean {
  if (!isBoundedCart(items, source === 'partner')) return false
  const seen = new Set<string>()
  for (const item of items) {
    if (!item) return false
    const id = source === 'partner' ? item.productId : item.id
    if (typeof id !== 'string' || !id || id.length > 128) return false
    if (source !== 'preview' && !isSelectedVariantsInput(item.selectedVariants)) return false
    if (source === 'preview' && typeof item.variantKey === 'string' && item.variantKey.length > 50_000) return false
    const variants = source === 'preview' ? parseVariantKey(item.variantKey) : (item.selectedVariants ?? []) as SelectedVariant[]
    if (!variants) return false
    const key = buildProductConfigurationKey(id, variants)
    if (seen.has(key)) return false
    seen.add(key)
  }
  return true
}
