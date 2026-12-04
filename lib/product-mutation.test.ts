import { describe, expect, it, vi } from 'vitest'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import { hasSkuChanged } from './product-sku'
import { applyProductChanges } from './product-mutation'
import { updateProductRequestSchema } from './product-mutation-schema'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

describe('hasSkuChanged', () => {
  it('treats the same SKU with casing or surrounding whitespace as unchanged', () => {
    expect(hasSkuChanged(' ABC-123 ', 'abc-123')).toBe(false)
  })

  it('detects a genuinely changed or cleared SKU', () => {
    expect(hasSkuChanged('ABC-123', 'XYZ-999')).toBe(true)
    expect(hasSkuChanged('ABC-123', undefined)).toBe(true)
  })
})

describe('applyProductChanges — manual ERP price approval', () => {
  const makeTx = (current: Record<string, unknown>) => {
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const tx = {
      product: {
        findUnique: vi.fn(async () => current),
        findUniqueOrThrow: vi.fn(async () => current),
        findFirst: vi.fn(async () => null),
        count: vi.fn(async () => 0),
        updateMany,
      },
      keyValueSetting: { findUnique: vi.fn(async () => null), update: vi.fn() },
    }
    return { tx: tx as unknown as ExtendedTransactionClient, updateMany }
  }
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: '22272', title: 'Matrix', brand: 'MATRIX', category: 'hair', price: 31.5, oldPrice: null, rating: 0,
    stock: 2, badges: [], images: [], isCustom: false, isDeleted: false, isActive: true, revision: 3,
    externalId: 'M604', erpPriceMissing: true, manualPriceApproved: false, manualApprovedPrice: null, ...overrides,
  })
  const dataOf = (updateMany: ReturnType<typeof vi.fn>) => (updateMany.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data

  it('a price edit alone never approves the local price', async () => {
    const { tx, updateMany } = makeTx(row())
    await applyProductChanges(tx, '22272', 3, { price: 29 })
    expect(dataOf(updateMany)).not.toHaveProperty('manualPriceApproved')
  })

  it('a price edit revokes an existing approval — re-approval must be explicit', async () => {
    const { tx, updateMany } = makeTx(row({ manualPriceApproved: true, manualApprovedPrice: 31.5 }))
    await applyProductChanges(tx, '22272', 3, { price: 35.5 })
    expect(dataOf(updateMany)).toMatchObject({ price: 35.5, manualPriceApproved: false, manualApprovedPrice: null })
  })

  it('an edit that keeps the price keeps the approval', async () => {
    const { tx, updateMany } = makeTx(row({ manualPriceApproved: true, manualApprovedPrice: 31.5 }))
    await applyProductChanges(tx, '22272', 3, { title: 'Matrix Light Master' })
    expect(dataOf(updateMany)).not.toHaveProperty('manualPriceApproved')
  })
})

describe('applyProductChanges — partial changes from the edit form', () => {
  const current = {
    id: 'p1', title: 'Shampoo', titleEn: 'English title', description: 'Kept description', brand: 'B', category: 'hair',
    price: 10, oldPrice: null, rating: 0, stock: 2, badges: ['new'], images: ['/a.jpg'], technicalSpecs: { 'Тип': 'крем' },
    isCustom: false, isDeleted: false, isActive: true, revision: 3, externalId: null,
    erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null,
  }
  const makeTx = (fields: Record<string, unknown> = {}) => {
    const row = { ...current, ...fields }
    const updateMany = vi.fn(async (_args: { where: Record<string, unknown>; data: Record<string, unknown> }) => ({ count: 1 }))
    const tx = {
      product: {
        findUnique: vi.fn(async () => row), findUniqueOrThrow: vi.fn(async () => row),
        findFirst: vi.fn(async () => null), count: vi.fn(async () => 0), updateMany,
      },
      keyValueSetting: { findUnique: vi.fn(async () => null), update: vi.fn() },
    }
    return { tx: tx as unknown as ExtendedTransactionClient, updateMany }
  }

  it('stores explicit clears and keeps every absent field unchanged', async () => {
    const { tx, updateMany } = makeTx()
    await applyProductChanges(tx, 'p1', 3, { titleEn: '', images: [], technicalSpecs: {} })
    const { where, data } = updateMany.mock.calls[0][0]
    expect(where).toEqual({ id: 'p1', revision: 3 })
    expect(data).toMatchObject({
      titleEn: '', images: [], technicalSpecs: {},
      title: 'Shampoo', description: 'Kept description', badges: ['new'], price: 10, stock: 2,
    })
  })

  it('saves a price change together with a cleared manufacturer email', async () => {
    const { tx, updateMany } = makeTx({ manufacturerEmail: 'maker@example.com' })
    const { changes } = updateProductRequestSchema.parse({ id: 'p1', revision: 3, changes: { price: 12.5, manufacturerEmail: '' } })
    await applyProductChanges(tx, 'p1', 3, changes)
    expect(updateMany.mock.calls[0][0].data).toMatchObject({ price: 12.5, manufacturerEmail: '', title: 'Shampoo' })
  })

  it('rejects a stale revision before writing', async () => {
    const { tx, updateMany } = makeTx()
    await expect(applyProductChanges(tx, 'p1', 2, { titleEn: '' })).rejects.toMatchObject({ status: 409 })
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('keeps the fresh ERP price when an administrator saves a pre-sync form', async () => {
    const openedRevision = current.revision
    const { tx, updateMany } = makeTx({ externalId: 'ERP-1', price: 12.5, revision: openedRevision + 1 })
    await expect(applyProductChanges(tx, 'p1', openedRevision, { price: 10, title: 'Edited title' }))
      .rejects.toMatchObject({ status: 409 })
    expect(updateMany).not.toHaveBeenCalled()
    expect(await tx.product.findUnique({ where: { id: 'p1' } })).toMatchObject({ price: 12.5 })
  })

  it('rejects ERP changes committed between the row read and the conditional write', async () => {
    const { tx, updateMany } = makeTx({ externalId: 'ERP-1' })
    updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(applyProductChanges(tx, 'p1', 3, { title: 'Edited title' }))
      .rejects.toMatchObject({ status: 409 })
    expect(updateMany.mock.calls[0][0].where).toEqual({ id: 'p1', revision: 3 })
  })
})

describe('applyProductChanges — variant options linked to stock products', () => {
  const PARENT = 'parent-1'
  const groupsJson = (ids: string[], extra: Record<string, unknown> = {}) => JSON.stringify([{
    name: 'Shade', required: true, options: ids.map((productId, index) => ({ value: `Shade ${index + 1}`, productId, ...extra })),
  }])
  type ChildRow = { id: string; isDeleted: boolean; technicalSpecs: Record<string, string> | null }
  const makeTx = (parentSpecs: Record<string, string> | null, children: ChildRow[] = []) => {
    const parent = {
      id: PARENT, title: 'Color cream', brand: 'B', category: 'hair', price: 10, oldPrice: null, rating: 0, stock: 0,
      badges: [], images: [], technicalSpecs: parentSpecs, isCustom: false, isDeleted: false, isActive: true, revision: 3,
      externalId: null, erpPriceMissing: false, manualPriceApproved: false, manualApprovedPrice: null,
    }
    const updateMany = vi.fn(async (_args: { where: Record<string, unknown>; data: Record<string, unknown> }) => ({ count: 1 }))
    const queryRaw = vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const ids = values[0] as string[]
      return [...children, { id: PARENT, isDeleted: false, technicalSpecs: parentSpecs }]
        .filter((row) => ids.includes(row.id)).sort((a, b) => a.id.localeCompare(b.id))
    })
    const executeRaw = vi.fn(async (_strings: TemplateStringsArray, ..._values: unknown[]) => 1)
    const tx = {
      product: {
        findUnique: vi.fn(async () => parent), findUniqueOrThrow: vi.fn(async () => parent),
        findFirst: vi.fn(async () => null), count: vi.fn(async () => 0), updateMany,
      },
      keyValueSetting: { findUnique: vi.fn(async () => null), update: vi.fn() },
      $queryRaw: queryRaw,
      $executeRaw: executeRaw,
    }
    return { tx: tx as unknown as ExtendedTransactionClient, updateMany, queryRaw, executeRaw }
  }
  const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?')
  const free = (id: string): ChildRow => ({ id, isDeleted: false, technicalSpecs: { 'Объём': '60 мл' } })

  it('locks the children once and marks every linked child with the parent id in one bulk update', async () => {
    const { tx, updateMany, queryRaw, executeRaw } = makeTx(null, [free('c1'), free('c2')])
    await applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: groupsJson(['c2', 'c1']) } })
    expect(updateMany).toHaveBeenCalledTimes(1)
    expect(queryRaw).toHaveBeenCalledTimes(1)
    expect(sqlOf(queryRaw.mock.calls[0])).toMatch(/ORDER BY id FOR UPDATE/)
    expect((queryRaw.mock.calls[0][1] as string[]).slice().sort()).toEqual(['c1', 'c2', PARENT].sort())
    expect(executeRaw).toHaveBeenCalledTimes(1)
    const [call] = executeRaw.mock.calls
    expect(sqlOf(call)).toMatch(/jsonb_build_object/)
    expect(sqlOf(call)).toMatch(/revision = revision \+ 1/)
    expect(sqlOf(call)).not.toMatch(/stock/i)
    expect(call.slice(1)).toEqual(expect.arrayContaining([PARENT, ['c2', 'c1']]))
  })

  it('removes the mark only from the child whose option was dropped', async () => {
    const linked = (id: string): ChildRow => ({ id, isDeleted: false, technicalSpecs: { __variantParentId: PARENT } })
    const { tx, executeRaw } = makeTx({ __variantGroupsJson: groupsJson(['c1', 'c2']) }, [linked('c1'), linked('c2')])
    await applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: groupsJson(['c1']) } })
    expect(executeRaw).toHaveBeenCalledTimes(2)
    const unlink = executeRaw.mock.calls.find((call) => !sqlOf(call).includes('jsonb_build_object'))!
    expect(sqlOf(unlink)).toMatch(/"technicalSpecs" - /)
    expect(sqlOf(unlink)).toMatch(/->>/)
    expect(unlink.slice(1)).toEqual(expect.arrayContaining([['c2'], PARENT]))
  })

  it.each([
    ['price_adjustment', groupsJson(['c1'], { priceAdjustment: 1 })],
    ['not_required', JSON.stringify([{ name: 'Shade', required: false, options: [{ value: 'A', productId: 'c1' }] }])],
    ['partial_links', JSON.stringify([{ name: 'Shade', required: true, options: [{ value: 'A', productId: 'c1' }, { value: 'B' }] }])],
    ['duplicate_child', groupsJson(['c1', 'c1'])],
    ['self_link', groupsJson([PARENT])],
    ['mixed_groups', JSON.stringify([{ name: 'Shade', required: true, options: [{ value: 'A', productId: 'c1' }] }, { name: 'Size', required: false, options: [{ value: 'S' }] }])],
  ])('rejects %s with 400 before writing anything', async (code, json) => {
    const { tx, updateMany, queryRaw, executeRaw } = makeTx(null, [free('c1')])
    await expect(applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: json } }))
      .rejects.toMatchObject({ message: code, status: 400 })
    expect(updateMany).not.toHaveBeenCalled()
    expect(queryRaw).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('rejects a child already linked to another parent with 409 and writes no marks', async () => {
    const { tx, executeRaw } = makeTx(null, [free('c1'), { id: 'c2', isDeleted: false, technicalSpecs: { __variantParentId: 'other-parent' } }])
    await expect(applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: groupsJson(['c1', 'c2']) } }))
      .rejects.toMatchObject({ message: 'child_linked_elsewhere', status: 409 })
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it.each([
    ['missing', []],
    ['deleted', [{ id: 'c1', isDeleted: true, technicalSpecs: null }]],
  ])('rejects a %s child with 400 child_not_found', async (_label, rows) => {
    const { tx, executeRaw } = makeTx(null, rows as ChildRow[])
    await expect(applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: groupsJson(['c1']) } }))
      .rejects.toMatchObject({ message: 'child_not_found', status: 400 })
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('rejects unparseable variant groups with 400 before writing anything', async () => {
    const { tx, updateMany, queryRaw, executeRaw } = makeTx({ __variantGroupsJson: groupsJson(['c1']) }, [free('c1')])
    await expect(applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: '[{"name":' } }))
      .rejects.toMatchObject({ message: 'invalid_variant_groups', status: 400 })
    await expect(applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: '{"name":"Shade"}' } }))
      .rejects.toMatchObject({ message: 'invalid_variant_groups', status: 400 })
    expect(updateMany).not.toHaveBeenCalled()
    expect(queryRaw).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('marks only children that do not already point at this parent', async () => {
    const { tx, executeRaw } = makeTx(null, [free('c1')])
    await applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: groupsJson(['c1']) } })
    expect(sqlOf(executeRaw.mock.calls[0])).toMatch(/IS DISTINCT FROM/)
  })

  it('rejects a child that is itself a parent, and a parent that is itself a child', async () => {
    const childParent = { id: 'c1', isDeleted: false, technicalSpecs: { __variantGroupsJson: groupsJson(['c9']) } }
    const first = makeTx(null, [childParent])
    await expect(applyProductChanges(first.tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: groupsJson(['c1']) } }))
      .rejects.toMatchObject({ message: 'child_is_parent', status: 400 })
    const second = makeTx({ __variantParentId: 'grand-parent' }, [free('c1')])
    await expect(applyProductChanges(second.tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: groupsJson(['c1']) } }))
      .rejects.toMatchObject({ message: 'child_is_parent', status: 400 })
    expect(first.executeRaw).not.toHaveBeenCalled()
    expect(second.executeRaw).not.toHaveBeenCalled()
  })

  it.each([
    ['sets', null, { 'Тип': 'крем', __variantParentId: 'attacker' }, undefined],
    ['replaces', { __variantParentId: 'real-parent' }, { 'Тип': 'крем', __variantParentId: 'attacker' }, 'real-parent'],
    ['removes', { __variantParentId: 'real-parent' }, { 'Тип': 'крем' }, 'real-parent'],
  ])('an edit that %s the incoming __variantParentId keeps the stored value', async (_label, stored, incoming, expected) => {
    const { tx, updateMany } = makeTx(stored as Record<string, string> | null)
    await applyProductChanges(tx, PARENT, 3, { technicalSpecs: incoming as Record<string, string> })
    const specs = updateMany.mock.calls[0][0].data.technicalSpecs as Record<string, string>
    expect(specs['Тип']).toBe('крем')
    expect(specs.__variantParentId).toBe(expected)
  })

  it('saves a legacy text-variant product exactly as before without touching any child', async () => {
    const legacy = JSON.stringify([{ name: 'Krāsu numurs', required: true, options: [{ value: 'A-11', priceAdjustment: 1.21 }, { value: '111' }] }])
    const edited = JSON.stringify([{ name: 'Krāsu numurs', required: true, options: [{ value: 'A-11', priceAdjustment: 2.42 }] }])
    const { tx, updateMany, queryRaw, executeRaw } = makeTx({ __variantGroupsJson: legacy })
    await applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: edited } })
    expect(updateMany.mock.calls[0][0].data.technicalSpecs).toEqual({ __variantGroupsJson: edited })
    expect(queryRaw).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('does not query children when the save does not change the variant groups', async () => {
    const json = groupsJson(['c1'])
    const { tx, queryRaw, executeRaw } = makeTx({ __variantGroupsJson: json }, [free('c1')])
    await applyProductChanges(tx, PARENT, 3, { title: 'Renamed' })
    await applyProductChanges(tx, PARENT, 3, { technicalSpecs: { 'Тип': 'крем', __variantGroupsJson: json } })
    expect(queryRaw).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
  })

  const sixtyOne = Array.from({ length: 61 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`)
  const sixtyOneJson = JSON.stringify([{
    name: 'Krāsu numurs', required: true,
    options: sixtyOne.map((productId, index) => ({ value: `Synthetic shade ${String(index).padStart(2, '0')} ${'x'.repeat(24)}`.slice(0, 45), productId })),
  }])

  it('accepts a parent with 61 linked options in the update request schema', () => {
    expect(sixtyOneJson.length).toBeLessThanOrEqual(10_000)
    const parsed = updateProductRequestSchema.safeParse({ id: PARENT, revision: 3, changes: { technicalSpecs: { __variantGroupsJson: sixtyOneJson } } })
    expect(parsed.success).toBe(true)
  })

  it('links 61 children with a fixed number of child queries', async () => {
    const { tx, queryRaw, executeRaw } = makeTx({ __variantGroupsJson: groupsJson(['old-child']) }, [...sixtyOne.map(free), { id: 'old-child', isDeleted: false, technicalSpecs: { __variantParentId: PARENT } }])
    await applyProductChanges(tx, PARENT, 3, { technicalSpecs: { __variantGroupsJson: sixtyOneJson } })
    expect(queryRaw).toHaveBeenCalledTimes(1)
    expect(executeRaw.mock.calls.length).toBeLessThanOrEqual(2)
  })
})
