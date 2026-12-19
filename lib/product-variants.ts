import type { VariantGroup, VariantOption, SelectedVariant, Product } from '@/data/products'

export const VARIANT_GROUPS_KEY = '__variantGroupsJson'

export function getVariantGroups(product: { technicalSpecs?: Record<string, string> | null }): VariantGroup[] | undefined {
  const raw = product.technicalSpecs?.[VARIANT_GROUPS_KEY]
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as VariantGroup[]) : undefined
  } catch {
    return undefined
  }
}

export function getMissingRequiredGroups(
  groups: VariantGroup[] | undefined,
  selected: SelectedVariant[]
): VariantGroup[] {
  if (!groups) return []
  return groups.filter(
    (g) => g.required && !selected.some((s) => s.groupName === g.name)
  )
}

/**
 * Identity of a variant choice: the same options always give the same key,
 * in whatever order they were chosen.
 */
export function buildVariantKey(selected: ReadonlyArray<Pick<SelectedVariant, 'groupName' | 'value'>> | undefined | null): string | undefined {
  if (!selected?.length) return undefined
  return JSON.stringify(selected.map(({ groupName, value }) => [groupName, value])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)))
}

/** Identity of a product/configuration shared by cart merging and server request validation. */
export function buildProductConfigurationKey(id: string, selected: Parameters<typeof buildVariantKey>[0]): string {
  return JSON.stringify([id, buildVariantKey(selected) ?? ''])
}

/** The choice behind a variant key; null when the value was not made by buildVariantKey. */
export function parseVariantKey(key: unknown): Array<Pick<SelectedVariant, 'groupName' | 'value'>> | null {
  if (key === undefined || key === null || key === '') return []
  if (typeof key !== 'string') return null
  try {
    const pairs: unknown = JSON.parse(key)
    if (!Array.isArray(pairs) || !pairs.every((pair) => Array.isArray(pair) && pair.length === 2)) return null
    const selected = pairs.map(([groupName, value]) => ({ groupName, value }))
    return isSelectedVariantsInput(selected) ? selected : null
  } catch {
    return null
  }
}

const MAX_SELECTED_VARIANTS = 20
const MAX_VARIANT_TEXT_LENGTH = 200

/** Shape check for an untrusted `selectedVariants` request value (no DB lookup). */
export function isSelectedVariantsInput(value: unknown): boolean {
  if (value === undefined || value === null) return true
  return Array.isArray(value) && value.length <= MAX_SELECTED_VARIANTS && value.every((entry) =>
    !!entry && typeof entry === 'object'
    && typeof (entry as SelectedVariant).groupName === 'string' && (entry as SelectedVariant).groupName.length <= MAX_VARIANT_TEXT_LENGTH
    && typeof (entry as SelectedVariant).value === 'string' && (entry as SelectedVariant).value.length <= MAX_VARIANT_TEXT_LENGTH)
}

/**
 * Re-derives a client's variant selection from the product's own variant groups (DB data).
 * Only group/value names are read from the request; priceAdjustment comes from the product.
 * Returns null when any selection does not exist on the product (or a group repeats).
 */
export function resolveSelectedVariants(technicalSpecs: unknown, requested: unknown): SelectedVariant[] | null {
  if (requested === undefined || requested === null) return []
  if (!isSelectedVariantsInput(requested)) return null
  const specs = technicalSpecs && typeof technicalSpecs === 'object' && !Array.isArray(technicalSpecs)
    ? technicalSpecs as Record<string, string>
    : null
  const groups = getVariantGroups({ technicalSpecs: specs }) ?? []
  const seenGroups = new Set<string>()
  const resolved: SelectedVariant[] = []
  for (const entry of requested as SelectedVariant[]) {
    if (seenGroups.has(entry.groupName)) return null
    seenGroups.add(entry.groupName)
    const option = groups.find((group) => group.name === entry.groupName)?.options.find((candidate) => candidate.value === entry.value)
    if (!option) return null
    resolved.push({
      groupName: entry.groupName,
      value: option.value,
      ...(typeof option.priceAdjustment === 'number' ? { priceAdjustment: option.priceAdjustment } : {}),
    })
  }
  return resolved
}

export function sumPriceAdjustment(selected: SelectedVariant[]): number {
  return selected.reduce((sum, v) => sum + (v.priceAdjustment ?? 0), 0)
}

/**
 * Unit price of a chosen configuration in exact cents, the one formula of the product page, the
 * cart and the server. Never below zero.
 */
export function variantUnitPrice(basePrice: number, selected: ReadonlyArray<Pick<SelectedVariant, 'priceAdjustment'>>): number {
  const cents = selected.reduce((sum, { priceAdjustment }) => sum + (Number.isFinite(priceAdjustment) ? Math.round(priceAdjustment! * 100) : 0), Math.round(basePrice * 100))
  return Math.max(0, cents) / 100
}

/**
 * The choice a line is sold with, resolved from the product's own groups. Null when an option does
 * not exist, a required group is left open, or a reduction would make a priced product free.
 */
export function resolveVariantsForSale(product: { price: number; technicalSpecs: unknown }, requested: unknown): SelectedVariant[] | null {
  const selected = resolveSelectedVariants(product.technicalSpecs, requested)
  if (!selected) return null
  if (getMissingRequiredGroups(getVariantGroups({ technicalSpecs: asSpecs(product.technicalSpecs) }), selected).length > 0) return null
  return product.price > 0 && variantUnitPrice(product.price, selected) <= 0 ? null : selected
}

export function getPreselectedVariants(groups: VariantGroup[] | undefined): SelectedVariant[] {
  if (!groups) return []
  const result: SelectedVariant[] = []
  for (const group of groups) {
    const option = group.options.find((o) => o.preselected)
    if (option) {
      result.push({ groupName: group.name, value: option.value, priceAdjustment: option.priceAdjustment })
    }
  }
  return result
}

/** Back-reference written by the server on a stock product ("child") linked from a parent's variant option. */
export const VARIANT_PARENT_KEY = '__variantParentId'

export type LinkedVariantError =
  | 'mixed_groups'
  | 'partial_links'
  | 'not_required'
  | 'price_adjustment'
  | 'duplicate_child'
  | 'self_link'

/** DB JSON narrowed to a specs record; anything else (null, array, scalar) has no specs. */
export function asSpecs(technicalSpecs: unknown): Record<string, string> | null {
  return technicalSpecs && typeof technicalSpecs === 'object' && !Array.isArray(technicalSpecs)
    ? technicalSpecs as Record<string, string>
    : null
}

function hasProductId(option: unknown): boolean {
  if (!option || typeof option !== 'object') return false
  const productId = (option as { productId?: unknown }).productId
  return typeof productId === 'string' && productId.length > 0
}

function linkedGroupsOf(groups: VariantGroup[] | undefined): VariantGroup[] {
  return (groups ?? []).filter((group) => !!group && Array.isArray(group.options) && group.options.some(hasProductId))
}

/** The group where at least one option links to a stock product. */
export function getLinkedVariantGroup(groups: VariantGroup[] | undefined): VariantGroup | undefined {
  return linkedGroupsOf(groups)[0]
}

export function isVariantParent(product: { technicalSpecs?: Record<string, string> | null }): boolean {
  return getLinkedVariantGroup(getVariantGroups(product)) !== undefined
}

export function getVariantParentId(product: { technicalSpecs?: Record<string, string> | null }): string | undefined {
  const value = product.technicalSpecs?.[VARIANT_PARENT_KEY]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function getLinkedChildIds(groups: VariantGroup[] | undefined): string[] {
  const group = getLinkedVariantGroup(groups)
  if (!group) return []
  return group.options.filter(hasProductId).map((option) => option.productId as string)
}

/** Structural rules for a parent's groups; legacy groups (no productId anywhere) always pass. */
export function validateLinkedVariantGroups(groups: VariantGroup[], selfId: string): LinkedVariantError[] {
  const linked = linkedGroupsOf(groups)
  if (linked.length === 0) return []
  const errors: LinkedVariantError[] = []
  if (groups.length !== 1) errors.push('mixed_groups')
  const options = linked.flatMap((group) => group.options)
  if (options.some((option) => !hasProductId(option))) errors.push('partial_links')
  if (linked.some((group) => !group.required)) errors.push('not_required')
  if (options.some((option) => !!option && typeof option === 'object' && option.priceAdjustment !== undefined && option.priceAdjustment !== null)) errors.push('price_adjustment')
  const ids = options.filter(hasProductId).map((option) => option.productId as string)
  if (new Set(ids).size !== ids.length) errors.push('duplicate_child')
  if (ids.includes(selfId)) errors.push('self_link')
  return errors
}

/** A link is valid only when the parent is live, lists the child, and the child points back. */
export function isValidVariantLink(
  parent: { id: string; isActive: boolean; isDeleted: boolean; technicalSpecs: unknown },
  child: { id: string; technicalSpecs: unknown },
): boolean {
  if (!parent.isActive || parent.isDeleted) return false
  const groups = getVariantGroups({ technicalSpecs: asSpecs(parent.technicalSpecs) })
  if (!getLinkedChildIds(groups).includes(child.id)) return false
  return getVariantParentId({ technicalSpecs: asSpecs(child.technicalSpecs) }) === parent.id
}

/** The child offer matching the selected option of the linked group, if any. */
export function pickVariantOffer(
  offers: Product[] | undefined,
  groups: VariantGroup[] | undefined,
  selected: SelectedVariant[],
): Product | undefined {
  const group = getLinkedVariantGroup(groups)
  if (!offers || !group) return undefined
  const choice = selected.find((entry) => entry?.groupName === group.name)
  if (!choice) return undefined
  const productId = group.options.find((option) => option?.value === choice.value)?.productId
  return productId ? offers.find((offer) => offer.id === productId) : undefined
}

/** A linked shade can be chosen only when its child is offered, purchasable and in stock. */
export function isVariantOptionAvailable(option: VariantOption | null | undefined, offers: Product[] | undefined): boolean {
  const productId = option?.productId
  const offer = productId ? offers?.find((candidate) => candidate.id === productId) : undefined
  return !!offer && !offer.priceUnavailable && offer.stock > 0
}

/**
 * Selection a product page starts with. Legacy groups keep their preselected options; the
 * linked group starts from the requested shade (a child id), else from its preselected option,
 * and only with an available shade — otherwise it starts empty and must be chosen.
 */
export function getInitialVariantSelection(
  groups: VariantGroup[] | undefined,
  offers: Product[] | undefined,
  shadeId?: string,
): SelectedVariant[] {
  const linked = getLinkedVariantGroup(groups)
  if (!linked) return getPreselectedVariants(groups)
  const selection = getPreselectedVariants(groups?.filter((group) => group !== linked))
  const available = linked.options.filter((option) => isVariantOptionAvailable(option, offers))
  const option = (shadeId ? available.find((candidate) => candidate.productId === shadeId) : undefined)
    ?? available.find((candidate) => candidate.preselected)
  return option ? [...selection, { groupName: linked.name, value: option.value }] : selection
}
