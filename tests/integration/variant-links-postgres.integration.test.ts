import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'

vi.mock('server-only', () => ({}))

// Variant option links on real PostgreSQL: row locks, one bulk write per direction, rollback of
// the parent and every child mark together, and two parents racing for the same child.
// Synthetic data only. Run against a disposable DB:
//   ALLOW_VARIANT_DB_TESTS=isolated-postgres DATABASE_URL=postgresql://…@127.0.0.1:…/… \
//     npx vitest run --config vitest.integration.config.ts tests/integration/variant-links-postgres.integration.test.ts
// CI runs it in the `account-merge-postgres` job against a postgres service container.
const enabled = process.env.ALLOW_VARIANT_DB_TESTS === 'isolated-postgres'
const suite = enabled ? describe : describe.skip

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

suite('variant option links on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let mutation: typeof import('@/lib/product-mutation')
  const created: string[] = []

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'variant link integration tests')
    ;({ prisma } = await import('@/lib/prisma'))
    mutation = await import('@/lib/product-mutation')
  })

  afterEach(async () => {
    await prisma.product.deleteMany({ where: { id: { in: created } } })
    created.length = 0
  })

  afterAll(async () => {
    if (prisma) await prisma.$disconnect()
  })

  async function product(id: string, technicalSpecs: Record<string, string> = { 'Объём': '60 мл' }, isActive = true) {
    created.push(id)
    await prisma.product.create({ data: {
      id, title: `Synthetic ${id}`, brand: 'Synthetic', price: 9.99, category: 'hair', stock: 7, isActive,
      images: [], badges: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [],
      technicalSpecs,
    } })
  }

  async function seed() {
    const tag = randomUUID().slice(0, 8)
    const ids = {
      parentA: `vl-${tag}-parent-a`, parentB: `vl-${tag}-parent-b`,
      c1: `vl-${tag}-c1`, c2: `vl-${tag}-c2`, c3: `vl-${tag}-c3`,
    }
    for (const id of Object.values(ids)) await product(id)
    return ids
  }

  const groupsJson = (childIds: string[]) => JSON.stringify([{
    name: 'Shade', required: true, options: childIds.map((productId, index) => ({ value: `Shade ${index + 1}`, productId })),
  }])

  async function row(id: string) {
    return prisma.product.findUniqueOrThrow({ where: { id }, select: { revision: true, stock: true, technicalSpecs: true } })
  }

  async function save(parentId: string, childIds: string[]) {
    const { revision } = await row(parentId)
    return prisma.$transaction((tx) => mutation.applyProductChanges(tx, parentId, revision, {
      technicalSpecs: { __variantGroupsJson: groupsJson(childIds) },
    }))
  }

  const parentOf = async (id: string) => ((await row(id)).technicalSpecs as Record<string, string> | null)?.__variantParentId

  it('marks linked children, unmarks a dropped one, and leaves other specs and stock alone', async () => {
    const ids = await seed()
    await save(ids.parentA, [ids.c1, ids.c2])
    expect(await row(ids.c1)).toEqual({ revision: 2, stock: 7, technicalSpecs: { 'Объём': '60 мл', __variantParentId: ids.parentA } })
    expect(await parentOf(ids.c2)).toBe(ids.parentA)

    await save(ids.parentA, [ids.c1])
    expect(await parentOf(ids.c1)).toBe(ids.parentA)
    expect(await row(ids.c2)).toEqual({ revision: 3, stock: 7, technicalSpecs: { 'Объём': '60 мл' } })
  })

  it('does not bump children that stay linked when options are renamed or reordered', async () => {
    const ids = await seed()
    await save(ids.parentA, [ids.c1, ids.c2])
    const before = await Promise.all([ids.c1, ids.c2].map(row))

    await save(ids.parentA, [ids.c2, ids.c1])

    expect(await Promise.all([ids.c1, ids.c2].map(row))).toEqual(before)
    expect((await row(ids.parentA)).revision).toBe(3)
  })

  it('links a hidden (inactive) child prepared before launch', async () => {
    const ids = await seed()
    const hidden = `${ids.c1}-hidden`
    await product(hidden, { 'Объём': '60 мл' }, false)

    await save(ids.parentA, [hidden])

    expect(await parentOf(hidden)).toBe(ids.parentA)
    expect((await prisma.product.findUniqueOrThrow({ where: { id: hidden }, select: { isActive: true } })).isActive).toBe(false)
  })

  it('keeps the server-written mark when the child itself is edited with a forged value', async () => {
    const ids = await seed()
    await save(ids.parentA, [ids.c1])
    const { revision } = await row(ids.c1)
    await prisma.$transaction((tx) => mutation.applyProductChanges(tx, ids.c1, revision, {
      technicalSpecs: { 'Объём': '90 мл', __variantParentId: ids.parentB },
    }))
    expect((await row(ids.c1)).technicalSpecs).toEqual({ 'Объём': '90 мл', __variantParentId: ids.parentA })
  })

  it('rolls back the parent and every child mark when one child belongs to another parent', async () => {
    const ids = await seed()
    await save(ids.parentB, [ids.c2])
    const before = await Promise.all([ids.parentA, ids.c1, ids.c2].map(row))

    await expect(save(ids.parentA, [ids.c1, ids.c2])).rejects.toMatchObject({ message: 'child_linked_elsewhere', status: 409 })

    expect(await Promise.all([ids.parentA, ids.c1, ids.c2].map(row))).toEqual(before)
    expect(await parentOf(ids.c1)).toBeUndefined()
    expect(await parentOf(ids.c2)).toBe(ids.parentB)
  })

  it('lets exactly one of two concurrent parents claim the same child', async () => {
    const ids = await seed()
    const results = await Promise.allSettled([save(ids.parentA, [ids.c1, ids.c3]), save(ids.parentB, [ids.c3, ids.c2])])

    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({ message: 'child_linked_elsewhere', status: 409 })

    const [winner, loser] = results[0].status === 'fulfilled' ? [ids.parentA, ids.parentB] : [ids.parentB, ids.parentA]
    expect(await parentOf(ids.c3)).toBe(winner)
    const loserOnly = loser === ids.parentA ? ids.c1 : ids.c2
    expect(await parentOf(loserOnly)).toBeUndefined()
    expect((await row(loser)).revision).toBe(1)
    expect((await row(loser)).technicalSpecs).toEqual({ 'Объём': '60 мл' })
  })

  it('makes a parent that reads the child while another save holds it wait, then refuses it', async () => {
    const ids = await seed()
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let linked!: () => void
    const linkedSignal = new Promise<void>((resolve) => { linked = resolve })
    const { revision } = await row(ids.parentA)
    const first = prisma.$transaction(async (tx) => {
      const result = await mutation.applyProductChanges(tx, ids.parentA, revision, {
        technicalSpecs: { __variantGroupsJson: groupsJson([ids.c3]) },
      })
      linked()
      await held
      return result
    })
    await linkedSignal
    const second = save(ids.parentB, [ids.c3])
    const secondOutcome = second.then(() => 'fulfilled', () => 'rejected')
    expect(await Promise.race([secondOutcome, sleep(300).then(() => 'pending')])).toBe('pending')
    release()

    await expect(first).resolves.toBeDefined()
    await expect(second).rejects.toMatchObject({ message: 'child_linked_elsewhere', status: 409 })
    expect(await parentOf(ids.c3)).toBe(ids.parentA)
    expect((await row(ids.parentB)).revision).toBe(1)
  })
})
