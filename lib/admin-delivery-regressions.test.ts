import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { Prisma } from '@/generated/prisma/client'
import { calculateOrderVat, extractVat, orderVat } from './tax'
import { getDeliveryLocations } from './delivery-locations'
import { DEFAULT_COMMERCE_SETTINGS } from './commerce-settings'

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  order: { findUnique: vi.fn(), update: vi.fn() },
  product: { findMany: vi.fn(), updateMany: vi.fn() },
  keyValueSetting: { findUnique: vi.fn(async () => null) },
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } }))
vi.mock('@/lib/server-audit', () => ({ appendServerAudit: vi.fn() }))
import { updateServerOrderByAdmin, updateServerOrderPayment, type AdminOrderUpdateInput } from './orders-data-store'

const product = { id: 'p1', title: 'Item', brand: 'Brand', image: '', category: 'hair', rating: 5, stock: 10, sku: 'SKU1', price: 60 }
const request = new NextRequest('https://shop.test/api/admin/orders')
const admin = { id: 'admin', platformRole: 'admin' } as never
const edit = (input: Partial<AdminOrderUpdateInput> = {}) => updateServerOrderByAdmin('o1', {
  items: [{ id: 'p1', quantity: 1 }], deliveryMethod: 'courier', country: 'LV', address: 'Street 1', city: 'Riga', postalCode: 'LV-1001', ...input,
}, admin, request)

describe('transactional admin delivery and pricing edits', () => {
  let current: Record<string, unknown>
  beforeEach(() => {
    vi.clearAllMocks()
    current = { id: 'o1', createdAt: new Date(), firstName: 'Buyer', lastName: 'Name',
      items: [{ ...product, quantity: 1 }], subtotal: 60, discount: 0, tax: extractVat(60), total: 69, delivery: 10,
      bonusSpent: 100, paymentStatus: 'unpaid', paymentMethod: 'paysera', paymentSessionId: 'old',
      stockReservationStatus: 'reserved', country: 'LV', deliveryMethod: 'courier', address: 'Street 1', city: 'Riga',
    }
    tx.order.findUnique.mockImplementation(async () => current)
    tx.keyValueSetting.findUnique.mockImplementation(async () => null)
    tx.product.findMany.mockResolvedValue([product])
    tx.product.updateMany.mockResolvedValue({ count: 1 })
    tx.order.update.mockImplementation(async ({ data }) => ({ ...current, ...data, deliveryLocation: data.deliveryLocation === Prisma.DbNull ? null : data.deliveryLocation }))
  })
  it('keeps €60 + €10 - 100 points at €69 after a non-economic edit and invalidates the old session', async () => {
    const result = await edit()
    expect(result.total).toBe(69)
    expect(result.paymentSessionId).toBeUndefined()
    expect(tx.product.updateMany).not.toHaveBeenCalled()
  })
  describe('VAT model of the edited order', () => {
    it('keeps the goods-only VAT of an order placed before the stage 3 rules', async () => {
      const result = await edit({ address: 'Street 9' })
      expect(result.tax).toBe(10.41)
      expect(orderVat(result).model).toBe('goods')
      const doubled = await edit({ items: [{ id: 'p1', quantity: 2 }] })
      expect(doubled.tax).toBe(extractVat(120))
    })
    it('keeps lines through two edits, including a VAT collision', async () => {
      Object.assign(current, { vatModel: 'lines', subtotal: 60, tax: extractVat(60), total: 60, delivery: 0, bonusSpent: 0 })
      const first = await edit({ deliveryMethod: 'pickup', pickupStoreId: 'riga-office' })
      expect(first).toMatchObject({ vatModel: 'lines', delivery: 0, tax: extractVat(60) })
      Object.assign(current, first)
      const second = await edit({ deliveryMethod: 'post', deliveryLocationId: getDeliveryLocations('post', 'LV')[0].id })
      expect(second.vatModel).toBe('lines')
      expect(second.tax).toBe(calculateOrderVat({ lines: [{ price: 60, quantity: 1 }], discount: 0, delivery: second.delivery }))
    })

    it('rejects excess previously spent points before saving financial changes', async () => {
      Object.assign(current, { vatModel: 'lines', subtotal: 120, items: [{ ...product, quantity: 2 }], bonusSpent: 10000, total: 30, tax: 5.21 })
      await expect(edit()).rejects.toMatchObject({ code: 'bonus_spend_exceeds_total' })
      expect(tx.order.update).not.toHaveBeenCalled()
    })

    it('recalculates the VAT of every line for an order placed under the stage 3 rules', async () => {
      // Goods 10.41 + delivery 1.74 - 100 points 0.17.
      Object.assign(current, { tax: 11.98, vatModel: 'lines' })
      expect(orderVat(current as never).model).toBe('lines')
      const result = await edit({ address: 'Street 9' })
      expect(result.tax).toBe(11.98)
      expect(orderVat(result).model).toBe('lines')
      const doubled = await edit({ items: [{ id: 'p1', quantity: 2 }] })
      expect(doubled.tax).toBe(calculateOrderVat({ lines: [{ price: 60, quantity: 2 }], discount: 0, delivery: doubled.delivery, bonusSpent: 100 }))
      expect(doubled.tax).not.toBe(extractVat(120))
    })
  })
  it.each([[0, 0, 70], [100, 10, 59], [1, 0, 69.99], [7000, 0, 0]])('preserves bonus %s and discount %s after a non-economic edit', async (bonusSpent, discount, total) => {
    Object.assign(current, { bonusSpent, discount, total, tax: extractVat(60 - discount) })
    const result = await edit()
    expect(result.discount).toBe(discount)
    expect(result.total).toBe(total)
  })
  it('keeps the surcharge of a text variant in an edited line', async () => {
    const selectedVariants = [{ groupName: 'Size', value: 'L', priceAdjustment: 7 }]
    const line = { ...product, price: 67, lineKey: 'p1::Size=L', variantLabel: 'Size: L', selectedVariants }
    Object.assign(current, { items: [{ ...line, quantity: 1 }], subtotal: 67, tax: extractVat(67), total: 77, bonusSpent: 0 })
    tx.product.findMany.mockResolvedValue([{ ...product, technicalSpecs: { __variantGroupsJson: JSON.stringify([
      { name: 'Size', required: true, options: [{ value: 'M' }, { value: 'L', priceAdjustment: 7 }] },
    ]) } }] as never)
    const result = await edit({ items: [{ id: 'p1', quantity: 2, lineKey: line.lineKey, variantLabel: line.variantLabel }] })
    expect(result.items[0]).toMatchObject({ price: 67, quantity: 2, selectedVariants })
    expect(result.subtotal).toBe(134)
  })
  describe('options of the edited lines', () => {
    const specs = (adjustment: number | null) => ({ __variantGroupsJson: JSON.stringify([
      { name: 'Size', required: true, options: [{ value: 'M' }, { value: 'S', priceAdjustment: -5 }, ...(adjustment === null ? [] : [{ value: 'L', priceAdjustment: adjustment }])] },
    ]) })
    const ordered = { ...product, price: 67, lineKey: 'p1::Size=L', variantLabel: 'Size: L', selectedVariants: [{ groupName: 'Size', value: 'L', priceAdjustment: 7 }] }
    const offer = (adjustment: number | null, rest: Record<string, unknown> = {}) => tx.product.findMany.mockResolvedValue([{ ...product, technicalSpecs: specs(adjustment), ...rest }] as never)
    beforeEach(() => Object.assign(current, { items: [{ ...ordered, quantity: 1 }], subtotal: 67, tax: extractVat(67), total: 77, bonusSpent: 0 }))

    it.each([['changed', 12], ['gone', null]])('keeps what the ordered option cost when it is %s now', async (_, adjustment) => {
      offer(adjustment)
      const result = await edit({ items: [{ id: 'p1', quantity: 2, lineKey: ordered.lineKey, variantLabel: 'forged', selectedVariants: [{ groupName: 'Size', value: 'S' }] }] })
      expect(result.items).toEqual([expect.objectContaining({ price: 67, quantity: 2, lineKey: ordered.lineKey, variantLabel: 'Size: L', selectedVariants: ordered.selectedVariants })])
    })
    it('changes nothing in a delivery-only edit after the surcharge moved', async () => {
      offer(12)
      expect((await edit({ items: [{ id: 'p1', quantity: 1, lineKey: ordered.lineKey }] })).total).toBe(77)
    })
    it('prices a newly chosen option from the product', async () => {
      offer(12)
      const result = await edit({ items: [{ id: 'p1', quantity: 1, lineKey: 'p1', selectedVariants: [{ groupName: 'Size', value: 'S', priceAdjustment: -50 } as never] }] })
      expect(result.items).toEqual([expect.objectContaining({ price: 55, lineKey: 'p1::Size=S', variantLabel: 'Size: S', selectedVariants: [{ groupName: 'Size', value: 'S', priceAdjustment: -5 }] })])
    })
    it.each([['no option', undefined], ['an unknown option', [{ groupName: 'Size', value: 'XXL' }]]])('refuses an added line with %s', async (_, selectedVariants) => {
      offer(7)
      await expect(edit({ items: [{ id: 'p1', quantity: 1, lineKey: 'p1', selectedVariants }] })).rejects.toMatchObject({ code: 'invalid_variant' })
      expect(tx.order.update).not.toHaveBeenCalled()
    })
    it('refuses the same option on two lines', async () => {
      offer(7)
      await expect(edit({ items: [{ id: 'p1', quantity: 1, lineKey: ordered.lineKey }, { id: 'p1', quantity: 1, selectedVariants: [{ groupName: 'Size', value: 'L' }] }] })).rejects.toMatchObject({ code: 'invalid_item' })
    })
    it('still edits an old line that was ordered without a choice', async () => {
      offer(7)
      current.items = [{ ...product, quantity: 1 }]
      expect((await edit({ items: [{ id: 'p1', quantity: 2, lineKey: 'legacy:o1:0' }] })).items[0].price).toBe(60)
    })
  })
  describe('an order imported from the old shop (VAT on top of net prices)', () => {
    const lines = [{ id: 'p1', quantity: 1, lineKey: 'legacy:o1:0' }]
    beforeEach(() => {
      Object.assign(current, {
        paymentProvider: null, paymentMethod: 'Payments.CheckMoneyOrder', deliveryMethod: 'Old shop pickup', stockReservationStatus: 'committed',
        items: [{ ...product, price: 100, quantity: 1 }], subtotal: 100, tax: 21, delivery: 0, bonusSpent: null, total: 121,
      })
      tx.product.findMany.mockResolvedValue([{ ...product, price: 121 }])
    })
    it.each([
      ['quantity', { items: [{ id: 'p1', quantity: 2 }] }],
      ['added line', { items: [...lines, { id: 'p2', quantity: 1 }] }],
      ['option', { items: [{ id: 'p1', quantity: 1, selectedVariants: [{ groupName: 'Size', value: 'L' }] }] }],
      ['variant label', { items: [{ id: 'p1', quantity: 1, variantLabel: 'Size: L' }] }],
      ['delivery location', { deliveryLocationId: getDeliveryLocations('post', 'LV')[0].id }],
      ['delivery location object', { deliveryLocation: getDeliveryLocations('post', 'LV')[0] }],
      ['delivery method', { deliveryMethod: 'courier' as const }],
      ['country', { country: 'LT' as const }],
      ['pickup store', { pickupStoreId: 'riga-office' }],
    ])('refuses a change of the %s', async (_, change) => {
      await expect(edit({ items: lines, deliveryMethod: undefined, ...change })).rejects.toMatchObject({ code: 'imported_order_amounts' })
      expect(tx.order.update).not.toHaveBeenCalled()
      expect(tx.product.updateMany).not.toHaveBeenCalled()
    })
    it.each(['unpaid', 'paid'])('still changes the address of an %s one and nothing else', async (paymentStatus) => {
      current.paymentStatus = paymentStatus
      const result = await edit({ items: lines, deliveryMethod: undefined, address: 'Street 2', city: 'Jelgava', postalCode: 'LV-3001' })
      expect(tx.order.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 'o1' }, data: { address: 'Street 2', city: 'Jelgava', postalCode: 'LV-3001' } })
      expect(result).toMatchObject({ subtotal: 100, tax: 21, total: 121, deliveryMethod: 'Old shop pickup', address: 'Street 2' })
      expect(tx.product.updateMany).not.toHaveBeenCalled()
    })
    it('is recognised once staff recorded a payment provider', async () => {
      current.paymentProvider = 'manual'
      await expect(edit({ items: [{ id: 'p1', quantity: 2 }] })).rejects.toMatchObject({ code: 'imported_order_amounts' })
    })

    it('prevents an address edit from switching a historical inferred pickup store', async () => {
      Object.assign(current, { deliveryMethod: 'pickup', pickupStoreId: null, deliveryLocation: null,
        address: 'Original store, LV-1073', tax: 0, total: 100, paymentProvider: 'manual' })
      await expect(edit({ items: lines, deliveryMethod: 'pickup', address: 'Other store, LV-1029' }))
        .rejects.toMatchObject({ code: 'imported_order_amounts' })
      expect(tx.order.update).not.toHaveBeenCalled()
      const result = await edit({ items: lines, deliveryMethod: 'pickup', address: 'Corrected store address, LV-1073' })
      expect(result).toMatchObject({ tax: 0, total: 100, address: 'Corrected store address, LV-1073' })
    })

    it('keeps the zero-tax historical model after an actual payment-provider update', async () => {
      Object.assign(current, { subtotal: 100.03, discount: 0.02, delivery: 5.07, tax: 0, total: 105.08, bonusSpent: 0,
        items: [{ ...product, price: 100.03, quantity: 1 }], deliveryMethod: 'courier', paymentSessionId: 'original' })
      // Prisma leaves omitted (undefined) fields intact.
      tx.order.update.mockImplementationOnce(async ({ data }) => {
        current = { ...current, ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) }
        return current
      })
      const recorded = await updateServerOrderPayment('o1', { paymentProvider: 'manual' })
      expect(recorded).toMatchObject({ paymentProvider: 'manual', paymentMethod: 'Payments.CheckMoneyOrder', paymentStatus: 'unpaid' })
      expect(orderVat(recorded!)).toMatchObject({ model: 'net', included: false, vat: 0, goodsWithoutVat: 100.01 })

      tx.order.update.mockClear()
      for (const change of [
        { items: [{ id: 'p1', quantity: 2 }] },
        { items: [{ id: 'p1', quantity: 1, selectedVariants: [{ groupName: 'Size', value: 'L' }] }] },
        { items: [{ id: 'p1', quantity: 1, variantLabel: 'Size: L' }] },
        { deliveryLocationId: getDeliveryLocations('post', 'LV')[0].id },
        { pickupStoreId: 'imanta' },
        { country: 'LT' as const },
      ]) {
        await expect(edit(change)).rejects.toMatchObject({ code: 'imported_order_amounts' })
      }
      expect(tx.order.update).not.toHaveBeenCalled()

      const financial = { subtotal: 100.03, discount: 0.02, delivery: 5.07, tax: 0, total: 105.08, bonusSpent: 0,
        items: current.items, paymentSessionId: 'original', paymentStatus: 'unpaid', paymentProvider: 'manual',
        deliveryMethod: 'courier', country: 'LV' }
      const result = await edit({ items: lines, address: 'Street 2', city: 'Jelgava', postalCode: 'LV-3001' })
      expect(tx.order.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 'o1' }, data: { address: 'Street 2', city: 'Jelgava', postalCode: 'LV-3001' } })
      expect(result).toMatchObject(financial)
      expect(tx.product.findMany).not.toHaveBeenCalled()
      expect(tx.product.updateMany).not.toHaveBeenCalled()
    })
  })
  it('needs a delivery method for an order of this shop', async () => {
    await expect(edit({ deliveryMethod: undefined })).rejects.toMatchObject({ code: 'invalid_item' })
    expect(tx.order.update).not.toHaveBeenCalled()
  })
  it('clears pickup on pickup → post', async () => {
    current.deliveryMethod = 'pickup'; current.pickupStoreId = 'riga-office'
    const result = await edit({ deliveryMethod: 'post', deliveryLocationId: getDeliveryLocations('post', 'LV')[0].id })
    expect(result.pickupStoreId).toBeUndefined()
    expect(result.deliveryLocation?.provider).toBe('omniva')
  })
  it('clears pickup on pickup → courier_riga inside the approved area', async () => {
    const settings = structuredClone(DEFAULT_COMMERCE_SETTINGS)
    settings.delivery.courier_riga.enabled = true
    settings.delivery.courier_riga.status = 'ready'
    settings.delivery.courier_riga.serviceAreaCities = ['Riga'] // test-only area
    tx.keyValueSetting.findUnique.mockResolvedValue({ value: settings } as never)
    current.deliveryMethod = 'pickup'; current.pickupStoreId = 'riga-office'
    const result = await edit({ deliveryMethod: 'courier_riga' })
    expect(result.pickupStoreId).toBeUndefined()
    expect(result.deliveryLocation).toBeUndefined()
    await expect(edit({ deliveryMethod: 'courier_riga', city: 'Jelgava' })).rejects.toThrow('delivery_unavailable')
  })
  it('never lets an admin switch an order to the Latvia-wide or legacy courier', async () => {
    current.deliveryMethod = 'pickup'; current.pickupStoreId = 'riga-office'
    for (const deliveryMethod of ['courier', 'courier_latvia'] as const) {
      await expect(edit({ deliveryMethod })).rejects.toThrow('delivery_unavailable')
    }
    expect(tx.order.update).not.toHaveBeenCalled()
  })
  it.each(['courier', 'courier_latvia'] as const)('keeps a historical %s order editable without changing its method', async deliveryMethod => {
    current.deliveryMethod = deliveryMethod
    const result = await edit({ deliveryMethod, city: 'Jelgava' })
    expect(result.deliveryMethod).toBe(deliveryMethod)
    expect(result.total).toBe(69)
  })
  it.each(['courier', 'post', 'pickup'] as const)('resolves %s → pickup store B and clears locker/postal fields', async previous => {
    current.deliveryMethod = previous; current.pickupStoreId = previous === 'pickup' ? 'riga-office' : undefined
    current.deliveryLocation = getDeliveryLocations('post', 'LV')[0]
    const result = await edit({ deliveryMethod: 'pickup', pickupStoreId: 'imanta', address: 'forged' })
    expect(result.pickupStoreId).toBe('imanta'); expect(result.address).not.toBe('forged')
    expect(result.deliveryLocation).toBeUndefined(); expect(result.postalCode).toBeUndefined()
  })
  it.each([undefined, 'fake'])('rejects missing/invalid store %s without persisting changes', async pickupStoreId => {
    await expect(edit({ deliveryMethod: 'pickup', pickupStoreId })).rejects.toThrow('invalid_pickup_store')
    expect(tx.order.update).not.toHaveBeenCalled()
  })
})

describe('admin edits of an order with a second-item discount split', () => {
  const discounted = { ...product, brand: 'Kemon', quantity: 2, promotionDiscount: 30, promotionDiscountedUnits: 1, promotionId: 'kemon-2nd' }
  // Ended and paused: an order placed under the campaign is still recalculated with its rules.
  const campaign = {
    id: 'kemon-2nd', name: 'Kemon 2nd', description: '', type: 'second_item_discount', discountPercent: 50,
    startDate: '2020-01-01', endDate: '2020-12-31', active: false, targetCategories: [], targetSubcategories: [], targetBrands: ['Kemon'],
    minOrderAmount: 0, createdAt: '', updatedAt: '',
  }
  let campaigns: unknown[]
  let current: Record<string, unknown>
  beforeEach(() => {
    vi.clearAllMocks()
    campaigns = [campaign]
    current = { id: 'o1', createdAt: new Date(), firstName: 'Buyer', lastName: 'Name',
      items: [discounted], subtotal: 120, discount: 30, tax: extractVat(90), total: 100, delivery: 10,
      bonusSpent: null, paymentStatus: 'unpaid', paymentMethod: 'paysera', paymentSessionId: 'old',
      stockReservationStatus: 'reserved', country: 'LV', deliveryMethod: 'courier', address: 'Street 1', city: 'Riga',
    }
    tx.order.findUnique.mockImplementation(async () => current)
    tx.keyValueSetting.findUnique.mockImplementation((async ({ where }: { where: { key: string } }) =>
      (where.key === 'promo-campaigns' ? { value: campaigns } : null)) as never)
    tx.product.findMany.mockResolvedValue([{ ...product, brand: 'Kemon' }])
    tx.product.updateMany.mockResolvedValue({ count: 1 })
    tx.order.update.mockImplementation(async ({ data }) => ({ ...current, ...data, deliveryLocation: data.deliveryLocation === Prisma.DbNull ? null : data.deliveryLocation }))
  })

  it('keeps the split and the discount when the lines are unchanged', async () => {
    const result = await edit({ items: [{ id: 'p1', quantity: 2 }], city: 'Jurmala' })
    expect(result.discount).toBe(30)
    expect(result.total).toBe(100)
    expect(result.items[0]).toMatchObject({ promotionDiscount: 30, promotionDiscountedUnits: 1, promotionId: 'kemon-2nd' })
  })

  it('removes the discount when a unit of the only pair is removed instead of scaling it', async () => {
    const result = await edit({ items: [{ id: 'p1', quantity: 1 }] })
    expect(result.discount).toBe(0)
    expect(result.subtotal).toBe(60)
    expect(result.total).toBe(70)
    expect(result.items[0]).not.toHaveProperty('promotionDiscount')
    expect(result.items[0]).not.toHaveProperty('promotionId')
    expect(result.paymentSessionId).toBeUndefined()
  })

  it('recalculates pairs for added units and a changed catalog price', async () => {
    tx.product.findMany.mockResolvedValue([{ ...product, brand: 'Kemon', price: 55 }])
    const result = await edit({ items: [{ id: 'p1', quantity: 4 }] })
    expect(result.subtotal).toBe(220)
    expect(result.discount).toBe(55) // two pairs, 27.50 each
    expect(result.items[0]).toMatchObject({ promotionDiscount: 55, promotionDiscountedUnits: 2, promotionId: 'kemon-2nd' })
  })

  it('refuses the edit when the campaign no longer exists, instead of guessing a discount', async () => {
    campaigns = []
    await expect(edit({ items: [{ id: 'p1', quantity: 1 }] })).rejects.toMatchObject({ code: 'second_item_campaign_missing' })
    expect(tx.order.update).not.toHaveBeenCalled()
  })
})

describe('admin edits of an order with a percent or promo discount', () => {
  const second = { ...product, id: 'p2', title: 'Other', price: 40 }
  let current: Record<string, unknown>
  const start = (items: object[], subtotal: number, discount: number) => {
    current = { id: 'o1', createdAt: new Date(), firstName: 'Buyer', lastName: 'Name',
      items, subtotal, discount, tax: extractVat(subtotal - discount), total: subtotal - discount + 10, delivery: 10,
      bonusSpent: null, paymentStatus: 'unpaid', paymentMethod: 'bank', paymentSessionId: null,
      stockReservationStatus: 'committed', country: 'LV', deliveryMethod: 'courier', address: 'Street 1', city: 'Riga',
    }
  }
  const shares = (items: Array<{ promotionDiscount?: number }>) => items.map((item) => item.promotionDiscount)
  beforeEach(() => {
    vi.clearAllMocks()
    tx.order.findUnique.mockImplementation(async () => current)
    tx.keyValueSetting.findUnique.mockImplementation(async () => null)
    tx.product.findMany.mockImplementation((async ({ where }: { where: { id: { in: string[] } } }) => [product, second].filter(({ id }) => where.id.in.includes(id))) as never)
    tx.product.updateMany.mockResolvedValue({ count: 1 })
    tx.order.update.mockImplementation(async ({ data }) => ({ ...current, ...data, deliveryLocation: data.deliveryLocation === Prisma.DbNull ? null : data.deliveryLocation }))
  })

  it('keeps the split of a discount on some goods while the lines stay the same', async () => {
    start([{ ...product, quantity: 1, promotionDiscount: 30 }, { ...second, quantity: 1 }], 100, 30)
    const result = await edit({ items: [{ id: 'p1', quantity: 1 }, { id: 'p2', quantity: 1 }], city: 'Jurmala' })
    expect([result.discount, shares(result.items)]).toEqual([30, [30, undefined]])
  })

  it('drops that split when the lines change: the new one would be a guess', async () => {
    start([{ ...product, quantity: 1, promotionDiscount: 30 }, { ...second, quantity: 1 }], 100, 30)
    const result = await edit({ items: [{ id: 'p1', quantity: 2 }, { id: 'p2', quantity: 1 }] })
    expect([result.discount, shares(result.items)]).toEqual([48, [undefined, undefined]])
  })

  it('splits a discount on the whole order again', async () => {
    start([{ ...product, quantity: 1, promotionDiscount: 6 }, { ...second, quantity: 1, promotionDiscount: 4 }], 100, 10)
    const result = await edit({ items: [{ id: 'p1', quantity: 2 }, { id: 'p2', quantity: 1 }] })
    expect([result.discount, shares(result.items)]).toEqual([16, [12, 4]])
  })

  it('does not invent a split for an order that never had one', async () => {
    start([{ ...product, quantity: 1 }, { ...second, quantity: 1 }], 100, 10)
    const result = await edit({ items: [{ id: 'p1', quantity: 2 }, { id: 'p2', quantity: 1 }] })
    expect([result.discount, shares(result.items)]).toEqual([16, [undefined, undefined]])
  })
})

describe('admin edits of an order with gift units', () => {
  const rule = { campaignId: 'plex-2-1', name: 'Plex 2+1', giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }
  const row = (id: string, price: number) => ({ ...product, id, price, brand: 'Kallos', externalId: null, erpPriceMissing: false, isActive: true, isDeleted: false, oldPrice: null, technicalSpecs: null, bulkPricingTiers: null, bonusRate: 0 })
  const rows = [row('p1', 10), row('p2', 8), row('p3', 5), row('p4', 4)]
  const line = (id: string, quantity: number, extra: Record<string, unknown> = {}) =>
    ({ ...rows.find((item) => item.id === id)!, quantity, promotionRules: [rule], ...extra })
  const campaign = {
    id: 'plex-2-1', name: 'Changed', description: '', type: 'buy_x_get_y', discountPercent: 0, giftMechanic: 'cheapest', buyQuantity: 9, getQuantity: 1,
    startDate: '2020-01-01', endDate: '2020-12-31', active: false, targetCategories: [], targetSubcategories: [], targetBrands: ['Kallos'], minOrderAmount: 0, createdAt: '', updatedAt: '',
  }
  let campaigns: unknown[]
  let current: Record<string, unknown>
  beforeEach(() => {
    vi.clearAllMocks()
    campaigns = []
    current = { id: 'o1', createdAt: new Date(), firstName: 'Buyer', lastName: 'Name',
      items: [line('p1', 2), line('p2', 1, { promotionDiscount: 8, promotionDiscountedUnits: 1, promotionId: 'plex-2-1' })],
      subtotal: 28, discount: 8, tax: extractVat(20), total: 30, delivery: 10,
      bonusSpent: null, paymentStatus: 'unpaid', paymentMethod: 'bank', stockReservationStatus: 'committed', country: 'LV', deliveryMethod: 'courier', address: 'Street 1', city: 'Riga',
    }
    tx.order.findUnique.mockImplementation(async () => current)
    tx.keyValueSetting.findUnique.mockImplementation((async ({ where }: { where: { key: string } }) =>
      (where.key === 'promo-campaigns' ? { value: campaigns } : null)) as never)
    tx.product.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => rows.filter((item) => where.id.in.includes(item.id)))
    tx.product.updateMany.mockResolvedValue({ count: 1 })
    tx.order.update.mockImplementation(async ({ data }) => ({ ...current, ...data, deliveryLocation: null }))
  })

  it('recalculates the gift from the rules stored in the order, also after the campaign was deleted', async () => {
    const result = await edit({ items: [{ id: 'p1', quantity: 5 }, { id: 'p2', quantity: 1 }] })
    expect(result).toMatchObject({ subtotal: 58, discount: 18 }) // 10 10 [10] 10 10 [8]
    expect(result.items.map((item) => item.promotionDiscountedUnits)).toEqual([1, 1])
  })

  it('takes the gift away with the group and keeps the rules, so a later edit brings it back', async () => {
    const result = await edit({ items: [{ id: 'p1', quantity: 2 }] })
    expect(result).toMatchObject({ subtotal: 20, discount: 0 })
    expect(result.items[0]).not.toHaveProperty('promotionId')
    expect(result.items[0].promotionRules).toEqual([rule])
    current = { ...current, items: result.items, subtotal: 20, discount: 0 }
    expect((await edit({ items: [{ id: 'p1', quantity: 3 }] })).discount).toBe(10)
  })

  it('keeps everything on a delivery-only edit', async () => {
    const result = await edit({ items: [{ id: 'p1', quantity: 2 }, { id: 'p2', quantity: 1 }], city: 'Jurmala' })
    expect(result.discount).toBe(8)
    expect(result.items[0].promotionRules).toEqual([rule])
    expect(result.items[1]).toMatchObject({ promotionDiscount: 8, promotionDiscountedUnits: 1, promotionId: 'plex-2-1', promotionRules: [rule] })
  })

  it('lets a newly added product join only while the campaign exists and covers it', async () => {
    const items = [{ id: 'p1', quantity: 2 }, { id: 'p4', quantity: 1 }]
    expect((await edit({ items })).discount).toBe(0)
    campaigns = [campaign] // its changed terms (9+1) do not matter, only its products
    const result = await edit({ items })
    expect(result.discount).toBe(4)
    expect(result.items[1].promotionRules).toEqual([rule])
  })

  it('recalculates several campaigns of one line together', async () => {
    const term = { type: 'percent', campaignId: 'sale', percent: 20, minOrderAmount: 0 }
    current = { ...current, subtotal: 40, discount: 12, items: [line('p1', 4, { promotionTerms: [term], promotionDiscount: 12,
      promotions: [{ campaignId: 'plex-2-1', units: 1, discount: 10 }, { campaignId: 'sale', units: 1, discount: 2 }] })] }
    const same = await edit({ items: [{ id: 'p1', quantity: 4 }], city: 'Jurmala' })
    expect(same.items[0]).toMatchObject({ promotionDiscount: 12, promotionTerms: [term], promotionRules: [rule], promotions: [{ units: 1, discount: 10 }, { units: 1, discount: 2 }] })
    const result = await edit({ items: [{ id: 'p1', quantity: 5 }] })
    expect(result).toMatchObject({ subtotal: 50, discount: 14 })
    expect(result.items[0]).toMatchObject({ promotionDiscount: 14, promotionTerms: [term], promotions: [{ campaignId: 'plex-2-1', units: 1 }, { campaignId: 'sale', units: 2, discount: 4 }] })
    expect((await edit({ items: [{ id: 'p1', quantity: 2 }] })).discount).toBe(4)
  })

  it('recalculates independent percentages by line, not by the average rate', async () => {
    const terms = (campaignId: string, percent: number) => [{ type: 'percent', campaignId, percent, minOrderAmount: 0 }]
    const { promotionRules: _, ...p1 } = line('p1', 2, { promotionDiscount: 5, promotions: [{ campaignId: 'one', units: 2, discount: 5 }], promotionTerms: terms('one', 25) })
    const { promotionRules: __, ...p2 } = line('p2', 1, { promotionDiscount: 2.8, promotions: [{ campaignId: 'two', units: 1, discount: 2.8 }], promotionTerms: terms('two', 35) })
    current = { ...current, items: [p1, p2], subtotal: 28, discount: 7.8 }
    const result = await edit({ items: [{ id: 'p1', quantity: 2 }, { id: 'p3', quantity: 1 }] })
    expect(result).toMatchObject({ subtotal: 25, discount: 5 })
    expect(result.items[1]).not.toHaveProperty('promotionTerms')
    campaigns = [{ ...campaign, id: 'two', type: 'discount', discountPercent: 90 }]
    expect((await edit({ items: [{ id: 'p1', quantity: 2 }, { id: 'p3', quantity: 1 }] })).discount).toBe(6.75)
  })

  it('keeps the variants of one product apart for identical items', async () => {
    const same = { ...rule, giftMechanic: 'same_product' }
    const variants = (value: string) => ({ lineKey: `p1::Size=${value}`, selectedVariants: [{ groupName: 'Size', value }], promotionRules: [same] })
    current = { ...current, subtotal: 40, discount: 10, items: [
      line('p1', 3, { ...variants('L'), promotionDiscount: 10, promotionDiscountedUnits: 1, promotionId: 'plex-2-1' }), line('p1', 1, variants('S')),
    ] }
    const result = await edit({ items: [{ id: 'p1', quantity: 2, lineKey: 'p1::Size=L' }, { id: 'p1', quantity: 1, lineKey: 'p1::Size=S' }] })
    expect(result.discount).toBe(0)
    expect(result.items[0].selectedVariants).toEqual([{ groupName: 'Size', value: 'L' }])
  })
})
