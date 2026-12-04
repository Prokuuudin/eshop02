import { Prisma } from '@/generated/prisma/client'
import { applyProductOverride, type ProductOverride } from '@/lib/product-overrides-store'
import { mapDbToProduct, mapProductToDbCreate } from '@/lib/product-overrides-mapping'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import type { ProductChanges } from '@/lib/product-mutation-schema'
import type { Product as PrismaProduct } from '@/generated/prisma/client'
import type { Product, VariantGroup } from '@/data/products'
import { hasSkuChanged } from '@/lib/product-sku'
import { approvalAfterPriceChange } from '@/lib/product-sellability'
import {
  VARIANT_PARENT_KEY, getLinkedChildIds, getVariantGroups, getVariantParentId, isVariantParent, validateLinkedVariantGroups,
} from '@/lib/product-variants'

export class ProductMutationError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function assertUniqueSku(tx: ExtendedTransactionClient, productId: string, sku?: string): Promise<void> {
  const normalized = sku?.trim()
  if (!normalized) return
  const duplicate = await tx.product.findFirst({ where: { sku: { equals: normalized, mode: 'insensitive' }, id: { not: productId } }, select: { id: true } })
  if (duplicate) throw new ProductMutationError('SKU already belongs to another product', 409)
}

export async function assertReferences(tx: ExtendedTransactionClient, productId: string, ...lists: Array<string[] | undefined>): Promise<void> {
  const ids = [...new Set(lists.flatMap((list) => list ?? []))]
  if (ids.includes(productId)) throw new ProductMutationError('A product cannot reference itself', 400)
  if (!ids.length) return
  const found = await tx.product.count({ where: { id: { in: ids }, isDeleted: false } })
  if (found !== ids.length) throw new ProductMutationError('One or more related products do not exist', 400)
}

const VARIANT_GROUPS_KEY = '__variantGroupsJson'

type Specs = Record<string, string>

function specsOf(value: unknown): Specs | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Specs : null
}

/**
 * `__variantParentId` is written only by a parent's save: whatever a request sends for it
 * (set, replace or remove), the stored value is kept.
 */
export function withStoredVariantParent(next: Specs | undefined, stored: unknown): Specs | undefined {
  if (!next) return next
  const { [VARIANT_PARENT_KEY]: _incoming, ...rest } = next
  const parentId = getVariantParentId({ technicalSpecs: specsOf(stored) })
  return parentId ? { ...rest, [VARIANT_PARENT_KEY]: parentId } : rest
}

/** Variant groups a save will store; a non-empty value that is not a JSON array is refused. */
export function parseNextVariantGroups(specs: Specs | undefined): VariantGroup[] {
  const groups = getVariantGroups({ technicalSpecs: specs })
  if (!groups && specs?.[VARIANT_GROUPS_KEY]) throw new ProductMutationError('invalid_variant_groups', 400)
  return groups ?? []
}

function assertLinkedVariantGroups(groups: VariantGroup[], selfId: string): void {
  const [error] = validateLinkedVariantGroups(groups, selfId)
  if (error) throw new ProductMutationError(error, 400)
}

type LockedProductRow = { id: string; isDeleted: boolean; technicalSpecs: unknown }

/**
 * Writes the child side of a parent's linked variant group inside the parent's transaction:
 * locks the parent and every old/new child (ascending id), validates them under the lock, then
 * one bulk UPDATE marks newly linked children (already marked ones keep their revision) and one
 * removes the mark from dropped ones. The
 * query count does not depend on the number of options. Stock fields are never touched.
 */
export async function syncVariantChildLinks(
  tx: ExtendedTransactionClient,
  parentId: string,
  previousChildIds: string[],
  nextGroups: VariantGroup[],
): Promise<void> {
  assertLinkedVariantGroups(nextGroups, parentId)
  const nextIds = getLinkedChildIds(nextGroups)
  const removedIds = [...new Set(previousChildIds)].filter((childId) => !nextIds.includes(childId))
  if (nextIds.length === 0 && removedIds.length === 0) return

  const lockIds = [...new Set([parentId, ...nextIds, ...removedIds])]
  const rows = await tx.$queryRaw<LockedProductRow[]>`
    SELECT id, "isDeleted", "technicalSpecs" FROM "Product" WHERE id = ANY(${lockIds}::text[]) ORDER BY id FOR UPDATE`
  const byId = new Map(rows.map((row) => [row.id, row]))

  if (nextIds.length > 0 && getVariantParentId({ technicalSpecs: specsOf(byId.get(parentId)?.technicalSpecs) })) {
    throw new ProductMutationError('child_is_parent', 400)
  }
  for (const childId of nextIds) {
    const child = byId.get(childId)
    if (!child || child.isDeleted) throw new ProductMutationError('child_not_found', 400)
    const specs = specsOf(child.technicalSpecs)
    if (isVariantParent({ technicalSpecs: specs })) throw new ProductMutationError('child_is_parent', 400)
    const owner = getVariantParentId({ technicalSpecs: specs })
    if (owner && owner !== parentId) throw new ProductMutationError('child_linked_elsewhere', 409)
  }

  if (nextIds.length > 0) {
    await tx.$executeRaw`
      UPDATE "Product"
         SET "technicalSpecs" = COALESCE("technicalSpecs", '{}'::jsonb) || jsonb_build_object(${VARIANT_PARENT_KEY}::text, ${parentId}::text),
             revision = revision + 1, "updatedAt" = now()
       WHERE id = ANY(${nextIds}::text[]) AND "technicalSpecs"->>${VARIANT_PARENT_KEY}::text IS DISTINCT FROM ${parentId}::text`
  }
  if (removedIds.length > 0) {
    await tx.$executeRaw`
      UPDATE "Product"
         SET "technicalSpecs" = "technicalSpecs" - ${VARIANT_PARENT_KEY}::text,
             revision = revision + 1, "updatedAt" = now()
       WHERE id = ANY(${removedIds}::text[]) AND "technicalSpecs"->>${VARIANT_PARENT_KEY}::text = ${parentId}::text`
  }
}

/**
 * Core product update: validates, applies `changes` on top of the current row (with any
 * CMS override cleared), and bumps `revision` optimistically. Shared by the direct admin
 * PUT endpoint and the price-batch revert endpoint so both go through identical business
 * rules (stock-sync guard, SKU/reference checks, override clearing).
 */
export async function applyProductChanges(
  tx: ExtendedTransactionClient,
  id: string,
  revision: number,
  changes: Partial<Omit<ProductChanges, 'oldPrice'>> & { oldPrice?: number | null },
): Promise<{ before: Product; next: PrismaProduct }> {
  const current = await tx.product.findUnique({ where: { id } })
  if (!current || current.isDeleted) throw new ProductMutationError('Product not found', 404)
  if (current.revision !== revision) throw new ProductMutationError('Product was changed by another administrator. Reload and try again.', 409)
  if (current.externalId && Object.hasOwn(changes, 'stock') && changes.stock !== current.stock) throw new ProductMutationError('Stock of a synchronized product cannot be changed manually', 400)
  await assertReferences(tx, id, changes.relatedProductIds, changes.oftenBoughtTogether)
  const setting = await tx.keyValueSetting.findUnique({ where: { key: 'product-overrides' } })
  const overrides = setting?.value && typeof setting.value === 'object' && !Array.isArray(setting.value)
    ? setting.value as Record<string, ProductOverride> : {}
  const before = applyProductOverride(mapDbToProduct(current), overrides[id])
  if (Object.hasOwn(changes, 'sku') && hasSkuChanged(before.sku, changes.sku)) {
    await assertUniqueSku(tx, id, changes.sku)
  }
  const nextProduct = {
    ...before,
    ...changes,
    oldPrice: changes.oldPrice === null ? undefined : (changes.oldPrice ?? before.oldPrice),
  }
  nextProduct.technicalSpecs = withStoredVariantParent(nextProduct.technicalSpecs, current.technicalSpecs)
  // Child links follow the stored row (never a CMS override); a save that leaves the
  // variant groups as stored does not touch any child.
  const storedSpecs = specsOf(current.technicalSpecs)
  const nextGroups = nextProduct.technicalSpecs
    && (nextProduct.technicalSpecs[VARIANT_GROUPS_KEY] ?? '') !== (storedSpecs?.[VARIANT_GROUPS_KEY] ?? '')
    ? parseNextVariantGroups(nextProduct.technicalSpecs)
    : undefined
  if (nextGroups) assertLinkedVariantGroups(nextGroups, id)
  const mapped = mapProductToDbCreate(nextProduct, current.isCustom)
  const { id: _id, isCustom: _custom, isDeleted: _deleted, ...data } = mapped
  const result = await tx.product.updateMany({ where: { id, revision }, data: { ...data, ...approvalAfterPriceChange(current, data.price), revision: { increment: 1 } } })
  if (result.count !== 1) throw new ProductMutationError('Product was changed by another administrator. Reload and try again.', 409)
  if (nextGroups) {
    await syncVariantChildLinks(tx, id, getLinkedChildIds(getVariantGroups({ technicalSpecs: storedSpecs })), nextGroups)
  }
  if (overrides[id]) {
    delete overrides[id]
    await tx.keyValueSetting.update({ where: { key: 'product-overrides' }, data: { value: overrides as Prisma.InputJsonValue } })
  }
  const next = await tx.product.findUniqueOrThrow({ where: { id } })
  return { before, next }
}
