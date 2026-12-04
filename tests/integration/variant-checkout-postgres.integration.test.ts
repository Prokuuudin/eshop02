import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { assertNotProductionDatabaseUrl } from '../../scripts/e2e-database-guard'
import { NextRequest } from 'next/server'
import type { ServerOrder } from '@/lib/orders-data-types'
import type { ServerUser } from '@/lib/server-auth'
import { GRINS_CHECKOUT_GATE_KEY as GATE_KEY } from '@/lib/grins-import-maintenance'

vi.mock('server-only', () => ({}))

// Checkout of variant-linked products on real PostgreSQL: the order path (server pricing inside
// the order transaction, then the stock hold) reserves only the child; the parent is never sold,
// never allocated and its stock fields never move, also on the staff paths (manual sale, order
// edit) that skip customer pricing. Synthetic data only. Run against a disposable DB:
//   ALLOW_VARIANT_DB_TESTS=isolated-postgres DATABASE_URL=postgresql://…@127.0.0.1:…/… \
//     npx vitest run --config vitest.integration.config.ts tests/integration/variant-checkout-postgres.integration.test.ts
// CI runs it in the `account-merge-postgres` job against a postgres service container.
const enabled = process.env.ALLOW_VARIANT_DB_TESTS === 'isolated-postgres'
const suite = enabled ? describe : describe.skip

suite('variant-linked checkout on isolated PostgreSQL', () => {
  let prisma: typeof import('@/lib/prisma')['prisma']
  let store: typeof import('@/lib/orders-data-store')
  let pricing: typeof import('@/lib/server-pricing')
  let previousGate: { value: unknown } | null = null
  const productIds: string[] = []
  const orderIds: string[] = []

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
    assertNotProductionDatabaseUrl(process.env.DATABASE_URL, 'variant checkout integration tests')
    // ERP-managed products write StockAllocation rows only with the ledger switched on.
    vi.stubEnv('GRINS_STOCK_LEDGER_ENABLED', 'true')
    ;({ prisma } = await import('@/lib/prisma'))
    store = await import('@/lib/orders-data-store')
    pricing = await import('@/lib/server-pricing')
    previousGate = await prisma.keyValueSetting.findUnique({ where: { key: GATE_KEY }, select: { value: true } })
    await prisma.user.create({ data: { id: staff.id, email: `${staff.id}@example.invalid`, passwordHash: 'x', platformRole: 'admin', updatedAt: new Date() } })
    await prisma.keyValueSetting.upsert({
      where: { key: GATE_KEY },
      create: { key: GATE_KEY, value: { checkoutClosed: false } },
      update: { value: { checkoutClosed: false } },
    })
  })

  afterEach(async () => {
    await prisma.orderNotificationOutbox.deleteMany({ where: { orderId: { in: orderIds } } })
    await prisma.stockAllocation.deleteMany({ where: { OR: [{ orderId: { in: orderIds } }, { productId: { in: productIds } }] } })
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } })
    await prisma.product.deleteMany({ where: { id: { in: productIds } } })
    productIds.length = 0
    orderIds.length = 0
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (!prisma) return
    if (previousGate) {
      await prisma.keyValueSetting.update({ where: { key: GATE_KEY }, data: { value: previousGate.value as object } })
    } else {
      await prisma.keyValueSetting.deleteMany({ where: { key: GATE_KEY } })
    }
    await prisma.user.deleteMany({ where: { id: staff.id } })
    await prisma.$disconnect()
  })

  async function product(id: string, price: number, technicalSpecs: Record<string, string>) {
    productIds.push(id)
    await prisma.product.create({ data: {
      id, title: `Synthetic ${id}`, brand: 'Synthetic', price, category: 'hair', isActive: true,
      // ERP-managed stock: grinsStock is the physical snapshot, stock the sellable remainder.
      externalId: `SYN-${id}`, grinsStock: 10, stock: 10,
      images: [], badges: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [],
      technicalSpecs,
    } })
  }

  async function seed() {
    const tag = randomUUID().slice(0, 8)
    const ids = { parent: `vc-${tag}-parent`, c1: `vc-${tag}-c1`, c2: `vc-${tag}-c2` }
    await product(ids.parent, 99, { __variantGroupsJson: JSON.stringify([{
      name: 'Shade', required: true, options: [{ value: 'Shade 1', productId: ids.c1 }, { value: 'Shade 2', productId: ids.c2 }],
    }]) })
    await product(ids.c1, 12.5, { __variantParentId: ids.parent })
    await product(ids.c2, 13.5, { __variantParentId: ids.parent })
    return ids
  }

  /** The checkout route's order path: authoritative pricing inside the order transaction, then the stock hold. */
  async function checkout(lines: Array<{ id: string; quantity: number }>): Promise<ServerOrder> {
    const base: Omit<ServerOrder, 'id'> = {
      createdAt: new Date().toISOString(), items: [], subtotal: 0, tax: 0, delivery: 0, discount: 0, total: 0,
      deliveryMethod: 'pickup', pickupStoreId: 'imanta', country: 'LV', paymentMethod: 'bank', paymentStatus: 'unpaid',
      firstName: 'Synthetic', lastName: 'Buyer', email: 'variant-checkout@example.invalid', phone: '', address: '', city: '',
      stockReservationStatus: 'reserved', stockReservedUntil: new Date(Date.now() + 35 * 60 * 1000).toISOString(),
    }
    const order = await store.createServerOrder(base, async (tx) => {
      const priced = await pricing.recomputeOrderPricing({ items: lines, deliveryMethod: 'pickup', country: 'LV', userBonusBalance: null }, tx)
      return {
        ...base,
        items: priced.items.map((item) => ({ id: item.id, title: item.id, brand: 'Synthetic', image: '', category: 'hair', rating: 0, stock: 0, price: item.price, quantity: item.quantity })),
        subtotal: priced.subtotal, tax: priced.tax, delivery: priced.delivery, discount: priced.discount, total: priced.total,
      }
    })
    orderIds.push(order.id)
    return order
  }

  // The audit write of an order edit locks the staff account, so it must exist as a user row.
  const staff: ServerUser = {
    id: `variant-staff-${randomUUID()}`, email: 'variant-staff@example.invalid', platformRole: 'admin',
    approvalRequired: false, auditLoggingEnabled: false, bonusPoints: 0, mustChangePassword: false, createdAt: new Date().toISOString(),
  }

  /** The admin manual-order path: staff-typed prices, no customer pricing, only the stock hold. */
  async function staffSale(lines: Array<{ id: string; quantity: number }>): Promise<ServerOrder> {
    const order = await store.createServerOrder({
      createdAt: new Date().toISOString(), subtotal: 10, tax: 0, delivery: 0, discount: 0, total: 10,
      items: lines.map((line) => ({ id: line.id, title: line.id, brand: 'Synthetic', image: '', category: 'hair', rating: 0, stock: 0, price: 10, quantity: line.quantity })),
      deliveryMethod: 'pickup', pickupStoreId: 'imanta', country: 'LV', paymentMethod: 'bank', paymentStatus: 'unpaid',
      firstName: 'Synthetic', lastName: 'Staff', email: 'variant-staff-sale@example.invalid', phone: '', address: '', city: '',
      stockReservationStatus: 'committed',
    }, undefined, { staffPricedSale: true, notificationSource: 'admin' })
    orderIds.push(order.id)
    return order
  }

  const stockOf = (id: string) => prisma.product.findUniqueOrThrow({ where: { id }, select: { stock: true, grinsStock: true } })
  const allocationsOf = (ids: string[]) => prisma.stockAllocation.findMany({
    where: { productId: { in: ids } }, select: { productId: true, quantity: true, status: true },
  })

  it('reserves only the child: allocation and stock change on the child, never on the parent', async () => {
    const ids = await seed()
    const order = await checkout([{ id: ids.c1, quantity: 3 }])

    expect(order.items).toEqual([expect.objectContaining({ id: ids.c1, price: 12.5, quantity: 3 })])
    expect(await allocationsOf([ids.parent, ids.c1, ids.c2])).toEqual([{ productId: ids.c1, quantity: 3, status: 'reserved' }])
    expect(await stockOf(ids.c1)).toEqual({ stock: 7, grinsStock: 10 })
    expect(await stockOf(ids.c2)).toEqual({ stock: 10, grinsStock: 10 })
    expect(await stockOf(ids.parent)).toEqual({ stock: 10, grinsStock: 10 })
  })

  it('rejects an order for the parent without a single reservation row or stock change', async () => {
    const ids = await seed()
    const ordersBefore = await prisma.order.count()

    for (const lines of [[{ id: ids.parent, quantity: 1 }], [{ id: ids.c1, quantity: 1 }, { id: ids.parent, quantity: 1 }]]) {
      await expect(checkout(lines)).rejects.toMatchObject({ name: 'ProductUnavailableError', items: [ids.parent] })
    }

    expect(await prisma.order.count()).toBe(ordersBefore)
    expect(await allocationsOf([ids.parent, ids.c1, ids.c2])).toEqual([])
    for (const id of [ids.parent, ids.c1, ids.c2]) expect(await stockOf(id)).toEqual({ stock: 10, grinsStock: 10 })
  })

  it('rejects a child whose parent is inactive, without a reservation', async () => {
    const ids = await seed()
    await prisma.product.update({ where: { id: ids.parent }, data: { isActive: false } })

    await expect(checkout([{ id: ids.c1, quantity: 1 }])).rejects.toMatchObject({ name: 'ProductUnavailableError', items: [ids.c1] })
    expect(await allocationsOf([ids.parent, ids.c1, ids.c2])).toEqual([])
    expect(await stockOf(ids.c1)).toEqual({ stock: 10, grinsStock: 10 })
  })

  it('rejects a staff manual sale of the parent: no order, no allocation, no stock change', async () => {
    const ids = await seed()
    const ordersBefore = await prisma.order.count()

    await expect(staffSale([{ id: ids.parent, quantity: 1 }])).rejects.toMatchObject({ name: 'InsufficientStockError', items: [ids.parent] })

    expect(await prisma.order.count()).toBe(ordersBefore)
    expect(await allocationsOf([ids.parent, ids.c1, ids.c2])).toEqual([])
    expect(await stockOf(ids.parent)).toEqual({ stock: 10, grinsStock: 10 })
  })

  it('still lets staff sell a child directly', async () => {
    const ids = await seed()
    await staffSale([{ id: ids.c2, quantity: 2 }])
    expect(await allocationsOf([ids.parent, ids.c1, ids.c2])).toEqual([{ productId: ids.c2, quantity: 2, status: 'committed' }])
    expect(await stockOf(ids.c2)).toEqual({ stock: 8, grinsStock: 10 })
  })

  it('rejects a staff manual sale when the child link is no longer valid', async () => {
    const ids = await seed()
    const ordersBefore = await prisma.order.count()
    await prisma.product.update({ where: { id: ids.parent }, data: { isActive: false } })

    await expect(staffSale([{ id: ids.c1, quantity: 1 }]))
      .rejects.toMatchObject({ name: 'InsufficientStockError', items: [ids.c1] })

    expect(await prisma.order.count()).toBe(ordersBefore)
    expect(await allocationsOf([ids.parent, ids.c1, ids.c2])).toEqual([])
    expect(await stockOf(ids.c1)).toEqual({ stock: 10, grinsStock: 10 })
  })

  const heldOn = async (ids: string[]) => {
    const rows = await prisma.stockAllocation.findMany({ where: { productId: { in: ids }, status: { in: ['reserved', 'committed'] } }, select: { productId: true, quantity: true } })
    return rows.reduce<Record<string, number>>((sum, row) => ({ ...sum, [row.productId]: (sum[row.productId] ?? 0) + row.quantity }), {})
  }
  const editQuantity = (orderId: string, id: string, quantity: number) => store.updateServerOrderByAdmin(orderId, {
    items: [{ id, quantity }], deliveryMethod: 'pickup', pickupStoreId: 'imanta', country: 'LV', address: '', city: '',
  }, staff, new NextRequest('https://example.test/api/admin/orders'))

  it('lets staff edit the quantity of an ordered shade up and down: only the child moves', async () => {
    const ids = await seed()
    const order = await checkout([{ id: ids.c1, quantity: 1 }])

    await editQuantity(order.id, ids.c1, 3)
    expect(await heldOn([ids.parent, ids.c1, ids.c2])).toEqual({ [ids.c1]: 3 })
    expect(await stockOf(ids.c1)).toEqual({ stock: 7, grinsStock: 10 })

    await editQuantity(order.id, ids.c1, 2)
    expect(await heldOn([ids.parent, ids.c1, ids.c2])).toEqual({ [ids.c1]: 2 })
    expect(await stockOf(ids.c1)).toEqual({ stock: 8, grinsStock: 10 })
    expect(await allocationsOf([ids.parent])).toEqual([])
    expect(await stockOf(ids.parent)).toEqual({ stock: 10, grinsStock: 10 })
  })

  it('rejects increasing an unlinked shade during a staff edit but still permits releasing its existing hold', async () => {
    const ids = await seed()
    const order = await checkout([{ id: ids.c1, quantity: 2 }])
    // Break the forward half of the link while retaining the marker. The accepted unlink race
    // does not change the rule for a later reservation attempt through the manager path.
    await prisma.product.update({ where: { id: ids.parent }, data: { technicalSpecs: { __variantGroupsJson: JSON.stringify([{
      name: 'Shade', required: true, options: [{ value: 'Shade 2', productId: ids.c2 }],
    }]) } } })

    await expect(editQuantity(order.id, ids.c1, 4))
      .rejects.toMatchObject({ name: 'AdminOrderUpdateError', code: 'insufficient_stock' })
    expect(await heldOn([ids.parent, ids.c1, ids.c2])).toEqual({ [ids.c1]: 2 })
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { items: true } })).items)
      .toEqual([expect.objectContaining({ id: ids.c1, quantity: 2 })])

    await editQuantity(order.id, ids.c1, 1)
    expect(await heldOn([ids.parent, ids.c1, ids.c2])).toEqual({ [ids.c1]: 1 })
    expect(await stockOf(ids.c1)).toEqual({ stock: 9, grinsStock: 10 })
    expect(await stockOf(ids.parent)).toEqual({ stock: 10, grinsStock: 10 })
  })

  it('rejects an admin order edit that adds the parent and leaves the order and stock as they were', async () => {
    const ids = await seed()
    const order = await checkout([{ id: ids.c1, quantity: 1 }])

    await expect(store.updateServerOrderByAdmin(order.id, {
      items: [{ id: ids.c1, quantity: 1 }, { id: ids.parent, quantity: 1 }],
      deliveryMethod: 'pickup', pickupStoreId: 'imanta', country: 'LV', address: '', city: '',
    }, staff, new NextRequest('https://example.test/api/admin/orders'))).rejects.toMatchObject({ name: 'AdminOrderUpdateError', code: 'insufficient_stock' })

    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { items: true } })).items).toEqual([expect.objectContaining({ id: ids.c1, quantity: 1 })])
    expect(await allocationsOf([ids.parent, ids.c1, ids.c2])).toEqual([{ productId: ids.c1, quantity: 1, status: 'reserved' }])
    expect(await stockOf(ids.parent)).toEqual({ stock: 10, grinsStock: 10 })
    expect(await stockOf(ids.c1)).toEqual({ stock: 9, grinsStock: 10 })
  })
})
