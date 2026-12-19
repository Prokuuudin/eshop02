import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Product, SelectedVariant } from '@/data/products'
import { buildProductConfigurationKey, isVariantParent, resolveVariantsForSale, sumPriceAdjustment, variantUnitPrice } from '@/lib/product-variants'
import { getCurrentUser } from '@/lib/auth'
import { isBoundedCart, MAX_CART_QUANTITY, MAX_LINE_QUANTITY, MAX_PRICED_LINES } from '@/lib/cart-limits'

export const cartLimitTranslationParams = {
  lines: MAX_PRICED_LINES,
  perLine: MAX_LINE_QUANTITY,
  total: MAX_CART_QUANTITY,
}

export type { SelectedVariant }

/** Cart keys use the canonical configuration and can be joined in checkout URLs without delimiters inside a key. */
export function buildCartLineKey(id: string, selectedVariants?: Parameters<typeof buildProductConfigurationKey>[1]): string {
  if (!selectedVariants?.length) return encodeURIComponent(id)
  return `variant:${encodeURIComponent(buildProductConfigurationKey(id, selectedVariants))}`
}

/** Preserve the existing stored order-line reference format for orders and staff edits. */
export function buildLineKey(id: string, selectedVariants?: SelectedVariant[]): string {
  if (!selectedVariants || selectedVariants.length === 0) return id
  return id + '::' + selectedVariants.map((v) => `${v.groupName}=${v.value}`).join(',')
}

type AddableProduct = {
  id: string
  titleKey?: string
  title: string
  titleEn?: string
  titleLv?: string
  brand: string
  image?: string
  images?: string[]
  price: number
  priceUnavailable?: boolean
  bonusRate?: number
  bulkPricingTiers?: Array<{ quantity: number; pricePerUnit: number }>
  minOrderQuantities?: Record<string, number>
  category?: string
  sku?: string
}

export type CartItem = {
  id: string
  lineKey: string
  selectedVariants?: SelectedVariant[]
  titleKey?: string
  title: string
  titleEn?: string
  titleLv?: string
  brand: string
  image?: string
  price: number
  quantity: number
  bonusRate?: number
  bulkPricingTiers?: Array<{ quantity: number; pricePerUnit: number }>
  minOrderQuantities?: Record<string, number>
  category?: string
  sku?: string
  variantLabel?: string
}

/**
 * Минимальная запись позиции, которая хранится за пользователем и переживает выход из аккаунта.
 * Без названий и цен: при восстановлении всё остальное берётся заново из каталога.
 */
export type CartLine = {
  id: string
  lineKey: string
  quantity: number
  selectedVariants?: Array<Pick<SelectedVariant, 'groupName' | 'value'>>
}

export type CartLineDetails = Omit<CartItem, 'quantity'>

export type PersistedCartState = {
  ownerId: string | null
  linesByUser: Record<string, CartLine[]>
  details: Record<string, CartLineDetails>
}

type CartStore = PersistedCartState & {
  items: CartItem[]
  limitWarning: number
  restoredLineKeys: Record<string, string[]>
  addItem: (product: AddableProduct, quantity: number, selectedVariants?: SelectedVariant[]) => boolean
  removeItem: (lineKey: string) => void
  updateQuantity: (lineKey: string, quantity: number) => void
  replaceWithItems: (items: CartItem[]) => boolean
  clearCart: () => void
  total: () => number
  /**
   * Переключает корзину на пользователя (null — гость/выход) и при необходимости восстанавливает её.
   * Возвращает число позиций, удалённых при восстановлении как больше не продаваемые.
   */
  syncCartUser: (userId: string | null) => Promise<number>
}

function toCartLine(item: Pick<CartItem, 'id' | 'lineKey' | 'quantity' | 'selectedVariants'>): CartLine {
  return {
    id: item.id,
    lineKey: item.lineKey,
    quantity: item.quantity,
    ...(item.selectedVariants?.length
      ? { selectedVariants: item.selectedVariants.map(({ groupName, value }) => ({ groupName, value })) }
      : {}),
  }
}

function toLineDetails(item: CartItem): CartLineDetails {
  const { quantity: _quantity, ...details } = item
  return details
}

/** Rekey a saved cart and combine equivalent configurations without discarding excess units. */
function normalizeCart(lines: CartLine[], details: Record<string, CartLineDetails>) {
  const byKey = new Map<string, CartLine>()
  const normalized: CartLine[] = []
  const normalizedDetails: Record<string, CartLineDetails> = Object.create(null)
  const restoredLineKeys: Record<string, string[]> = Object.create(null)
  let changed = false
  for (const line of lines) {
    // Let catalogue restoration report malformed quantities as it did before.
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      normalized.push(line)
      continue
    }
    const key = buildCartLineKey(line.id, line.selectedVariants)
    if (key !== line.lineKey) {
      const aliases = restoredLineKeys[line.lineKey] ?? []
      if (!aliases.includes(key)) restoredLineKeys[line.lineKey] = [...aliases, key]
      changed = true
    }
    const existing = byKey.get(key)
    if (existing) {
      existing.quantity += line.quantity
      changed = true
    } else {
      const entry = { ...line, lineKey: key }
      byKey.set(key, entry)
      normalized.push(entry)
    }
    const detail = details[line.lineKey]
    if (detail && !normalizedDetails[key] && buildCartLineKey(detail.id, detail.selectedVariants) === key) {
      normalizedDetails[key] = { ...detail, lineKey: key }
    }
  }
  return { lines: changed ? normalized : lines, details: changed ? normalizedDetails : details, restoredLineKeys, changed }
}

function buildLineDetails(product: AddableProduct, selectedVariants?: SelectedVariant[]): CartLineDetails {
  const variants = selectedVariants?.length ? selectedVariants : undefined
  return {
    id: product.id,
    lineKey: buildCartLineKey(product.id, variants),
    selectedVariants: variants,
    variantLabel: variants ? variants.map((v) => `${v.groupName}: ${v.value}`).join(', ') : undefined,
    titleKey: product.titleKey,
    title: product.title,
    titleEn: product.titleEn,
    titleLv: product.titleLv,
    brand: product.brand,
    image: product.image || product.images?.[0],
    price: variantUnitPrice(product.price, variants ?? []),
    bonusRate: product.bonusRate,
    bulkPricingTiers: product.bulkPricingTiers,
    minOrderQuantities: product.minOrderQuantities,
    category: product.category,
    sku: product.sku,
  }
}

/** Строка прошлого заказа или шаблона как товар для addItem: её цена уже включает доплату, addItem прибавит её снова. */
export function toAddableProduct(item: CartItem): AddableProduct {
  return { ...item, price: item.price - sumPriceAdjustment(item.selectedVariants ?? []) }
}

// Видимые позиции = строки активного пользователя, для которых уже есть актуальные детали.
export function composeCartItems(lines: CartLine[] | undefined, details: Record<string, CartLineDetails>): CartItem[] {
  return (lines ?? []).flatMap((line) => {
    const lineDetails = details[line.lineKey]
    return lineDetails ? [{ ...lineDetails, quantity: line.quantity }] : []
  })
}

function withOwnerLines(
  state: PersistedCartState,
  lines: CartLine[],
  details: Record<string, CartLineDetails>
): Partial<CartStore> {
  if (!state.ownerId) return {}
  return {
    linesByUser: { ...state.linesByUser, [state.ownerId]: lines },
    details,
    items: composeCartItems(lines, details),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * v0/v1 хранили одну общую корзину `items`. Прежний CartUserSync очищал её при каждой смене
 * пользователя, поэтому она принадлежит тому, кто сейчас вошёл в этом браузере; без входа
 * владельца не определить — такие позиции отбрасываются.
 */
export function migrateCartState(persistedState: unknown, version: number, currentUserId: string | null): unknown {
  if (version >= 2) return persistedState
  const legacyItems = isRecord(persistedState) && Array.isArray(persistedState.items)
    ? (persistedState.items as Array<Record<string, unknown>>)
    : []
  // Бэкафилл lineKey для корзин, сохранённых до введения составного ключа.
  const items = legacyItems
    .filter((item) => typeof item.id === 'string' && Number(item.quantity) > 0)
    .map((item) => (typeof item.lineKey === 'string' && item.lineKey.length > 0
      ? item
      : { ...item, lineKey: buildCartLineKey(item.id as string, item.selectedVariants as SelectedVariant[] | undefined) }
    )) as unknown as CartItem[]
  if (!currentUserId || items.length === 0) {
    return { ownerId: currentUserId, linesByUser: {}, details: {} } satisfies PersistedCartState
  }
  return {
    ownerId: currentUserId,
    linesByUser: { [currentUserId]: items.map(toCartLine) },
    details: Object.fromEntries(items.map((item) => [item.lineKey, toLineDetails(item)])),
  } satisfies PersistedCartState
}

export function mergePersistedCart(persistedState: unknown, currentState: CartStore): CartStore {
  if (!isRecord(persistedState)) return currentState
  const linesByUser = isRecord(persistedState.linesByUser) ? persistedState.linesByUser as Record<string, CartLine[]> : {}
  // Хранилище могли оставить под другим входом (другая вкладка, истёкшая сессия): чужие
  // детали не показываем ни на один рендер, корзина восстановится через syncCartUser.
  const persistedOwnerId = typeof persistedState.ownerId === 'string' ? persistedState.ownerId : null
  const ownerId = getCurrentUser()?.id ?? null
  // Детали с ценами хранятся только за активным пользователем.
  const savedDetails = ownerId && ownerId === persistedOwnerId && isRecord(persistedState.details)
    ? persistedState.details as Record<string, CartLineDetails>
    : {}
  const normalized = normalizeCart(ownerId ? linesByUser[ownerId] ?? [] : [], savedDetails)
  return {
    ...currentState,
    ownerId,
    linesByUser: ownerId && normalized.changed ? { ...linesByUser, [ownerId]: normalized.lines } : linesByUser,
    details: normalized.details,
    restoredLineKeys: normalized.restoredLineKeys,
    items: ownerId ? composeCartItems(normalized.lines, normalized.details) : [],
  }
}

const MAX_PRODUCT_BATCH = 100 // = MAX_BATCH_IDS в app/api/products/route.ts

/**
 * Подтягивает актуальные данные и цены для строк пользователя без деталей (после входа или
 * смены пользователя). Цену и надбавки вариантов даёт каталог; checkout всё равно пересчитывает
 * заказ на сервере. Пропавшие из витрины, непродаваемые товары, исчезнувшие варианты и строки
 * с испорченным количеством удаляются; остальные строки восстанавливаются независимо от них.
 * Возвращает число удалённых строк.
 */
export async function restoreCartForUser(userId: string): Promise<number> {
  const state = useCart.getState()
  if (state.ownerId !== userId) return 0
  const normalized = normalizeCart(state.linesByUser[userId] ?? [], state.details)
  if (normalized.changed) {
    useCart.setState({ ...withOwnerLines(state, normalized.lines, normalized.details), restoredLineKeys: normalized.restoredLineKeys })
  }
  const ids = [...new Set(normalized.lines.filter((line) => !normalized.details[line.lineKey] || !Number.isSafeInteger(line.quantity) || line.quantity <= 0).map((line) => line.id))]
  if (ids.length === 0) return 0

  const products: Product[] = []
  try {
    for (let i = 0; i < ids.length; i += MAX_PRODUCT_BATCH) {
      const chunk = ids.slice(i, i + MAX_PRODUCT_BATCH)
      const res = await fetch(`/api/products?ids=${chunk.map(encodeURIComponent).join(',')}`)
      if (!res.ok) return 0
      products.push(...(((await res.json()) as { data?: { products?: Product[] } }).data?.products ?? []))
    }
  } catch {
    return 0 // Сеть недоступна: строки остаются, следующая синхронизация попробует снова.
  }
  // Без действующей сессии API вырезает цены у всех товаров — проверить позиции нечем, ничего
  // не удаляем. Товар без действующей B2B-цены приходит без цены и при живой сессии, но с
  // флагом priceUnavailable: он удаляется ниже и не мешает восстановить остальные строки.
  if (products.some((product) => !product.priceUnavailable && typeof product.price !== 'number')) return 0

  const byId = new Map(products.map((product) => [product.id, product]))
  const requestedIds = new Set(ids)
  let removed = 0
  useCart.setState((state) => {
    if (state.ownerId !== userId) return state // пользователь сменился, пока шёл запрос
    removed = 0
    const nextDetails = { ...state.details }
    const nextLines = (state.linesByUser[userId] ?? []).filter((line) => {
      if (!requestedIds.has(line.id)) return true // добавлено во время запроса, детали уже свежие
      const product = byId.get(line.id)
      // A linked variant parent is never sold itself: only its shades (own ids) are.
      const variants = product && !product.priceUnavailable && Number.isFinite(product.price) && !isVariantParent(product)
        && Number.isSafeInteger(line.quantity) && line.quantity > 0
        ? resolveVariantsForSale({ price: product.price, technicalSpecs: product.technicalSpecs }, line.selectedVariants)
        : null
      if (!product || !variants) {
        removed += 1
        return false
      }
      nextDetails[line.lineKey] = buildLineDetails(product, variants)
      return true
    })
    const remainingKeys = new Set(nextLines.map((line) => line.lineKey))
    for (const key of Object.keys(nextDetails)) if (!remainingKeys.has(key)) delete nextDetails[key]
    return withOwnerLines(state, nextLines, nextDetails)
  })
  return removed
}

export const useCart = create<CartStore>()(
  persist(
    (set, get) => ({
      ownerId: null,
      linesByUser: {},
      details: {},
      items: [],
      limitWarning: 0,
      restoredLineKeys: {},
      syncCartUser: async (userId: string | null) => {
        if (get().ownerId !== userId) {
          // Корзина прежнего пользователя остаётся в linesByUser; его названия и цены — нет.
          set({ ownerId: userId, details: {}, items: [], restoredLineKeys: {} })
        }
        if (!userId) return 0
        const removed = await restoreCartForUser(userId)
        const state = get()
        // Keep old, oversized carts intact so the customer can reduce quantities or remove lines.
        if (state.ownerId === userId && !isBoundedCart(state.linesByUser[userId] ?? [])) {
          set({ limitWarning: state.limitWarning + 1 })
        }
        return removed
      },
      addItem: (product: AddableProduct, quantity: number, selectedVariants?: SelectedVariant[]) => {
        // Корзина только для авторизованных: UI-гейты это уже обеспечивают,
        // здесь — последний рубеж для любых обходных путей (консоль, старый код).
        const user = typeof window === 'undefined' ? null : getCurrentUser()
        if (!user) return false
        // Not for sale (no valid B2B price) or no price at all — nothing sensible to add.
        // Checkout rejects such lines server-side anyway; this keeps the cart honest.
        if (product.priceUnavailable || !Number.isFinite(product.price)) return false
        if (get().ownerId !== user.id) void get().syncCartUser(user.id)
        const lineDetails = buildLineDetails(product, selectedVariants)
        const state = get()
        const lines = state.linesByUser[user.id] ?? []
        const existing = lines.find((line) => line.lineKey === lineDetails.lineKey)
        const nextLines = existing
          ? lines.map((line) => (line === existing ? { ...line, quantity: line.quantity + quantity } : line))
          : [...lines, toCartLine({ ...lineDetails, quantity })]
        if (!Number.isSafeInteger(quantity) || quantity <= 0 || !isBoundedCart(nextLines)) {
          set({ limitWarning: state.limitWarning + 1 })
          return false
        }
        set(withOwnerLines(state, nextLines, { ...state.details, [lineDetails.lineKey]: lineDetails }))
        return true
      },
      removeItem: (lineKey: string) => {
        set((state) => {
          const nextDetails = { ...state.details }
          delete nextDetails[lineKey]
          const lines = state.ownerId ? state.linesByUser[state.ownerId] ?? [] : []
          return withOwnerLines(state, lines.filter((line) => line.lineKey !== lineKey), nextDetails)
        })
      },
      updateQuantity: (lineKey: string, quantity: number) => {
        if (quantity <= 0) {
          get().removeItem(lineKey)
        } else {
          set((state) => {
            const lines = state.ownerId ? state.linesByUser[state.ownerId] ?? [] : []
            const existing = lines.find((line) => line.lineKey === lineKey)
            if (!existing) return state
            const nextLines = lines.map((line) => (line.lineKey === lineKey ? { ...line, quantity } : line))
            // A decrease can repair a legacy cart one step at a time, even while it is still oversized.
            if (!Number.isSafeInteger(quantity) || (quantity > existing.quantity && !isBoundedCart(nextLines))) {
              return { limitWarning: state.limitWarning + 1 }
            }
            return withOwnerLines(state, nextLines, state.details)
          })
        }
      },
      replaceWithItems: (items: CartItem[]) => {
        const user = typeof window === 'undefined' ? null : getCurrentUser()
        if (user && get().ownerId !== user.id) void get().syncCartUser(user.id)
        if (!get().ownerId) return false
        const canonicalItems = items.map((item) => ({ ...item, lineKey: buildCartLineKey(item.id, item.selectedVariants) }))
        const normalized = normalizeCart(canonicalItems.map(toCartLine), Object.fromEntries(canonicalItems.map((item) => [item.lineKey, toLineDetails(item)])))
        if (!isBoundedCart(normalized.lines)) {
          set((state) => ({ limitWarning: state.limitWarning + 1 }))
          return false
        }
        set((state) => withOwnerLines(
          state,
          normalized.lines,
          normalized.details
        ))
        return true
      },
      clearCart: () => {
        set((state) => ({ ...withOwnerLines(state, [], {}), details: {}, items: [] }))
      },
      total: () => {
        return get().items.reduce((sum, item) => sum + item.price * item.quantity, 0)
      }
    }),
    {
      name: 'cart-store',
      version: 2,
      migrate: (persistedState, version) =>
        migrateCartState(persistedState, version, getCurrentUser()?.id ?? null) as CartStore,
      partialize: (state): PersistedCartState => ({
        ownerId: state.ownerId,
        linesByUser: state.linesByUser,
        details: state.details,
      }),
      merge: mergePersistedCart,
    }
  )
)
