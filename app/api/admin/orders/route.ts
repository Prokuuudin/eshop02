import { PricingComplexityError } from '@/lib/cart-limits'
import { CheckoutMaintenanceError } from '@/lib/grins-import-maintenance'
import { isAccountOwnerMissing } from '@/lib/account-owner-lock'
import { validateOrderDelivery, OrderDeliveryError } from '@/lib/validate-order-delivery'
import { calcDeliveryFee } from '@/lib/delivery'
import { getShippingSettings } from '@/lib/shipping-settings-server'
import { NextRequest, NextResponse } from 'next/server'
import { getCorrelationId, logApiError } from '@/lib/observability'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission } from '@/lib/server-auth'
import {
  AdminOrderUpdateError,
  updateServerOrderByAdmin,
  createServerOrder,
  InsufficientStockError,
  PromoCodeUsageLimitError,
  type ServerOrder,
} from '@/lib/orders-data-store'
import { parseOffsetPagination } from '@/lib/pagination'
import { adminOrderCreateSchema, adminOrderUpdateSchema } from '@/lib/api-schemas'
import { appendServerAudit } from '@/lib/server-audit'
import { productIdsForDamagedOrderItems, repairOrderItemTitles } from '@/lib/order-item-title-repair'
import { z } from 'zod'
import { stockLedgerFlags } from '@/lib/stock-ledger-config'
import { scheduleImmediateAdminOrderNotification } from '@/lib/order-admin-notification-dispatch'
import { ORDER_BONUS_SHORTFALL, readOrderBonusShortfalls } from '@/lib/order-bonus'
import { getInvoiceCustomerNumbers } from '@/lib/invoice-customer-number'
import { NEW_SHOP_ORDER_WHERE } from '@/lib/order-origin'
import { splitDiscount } from '@/lib/discount-split'
import { withCampaignSplit, withDiscountShare } from '@/lib/orders-data-mapping'
import { toCents } from '@/lib/second-item-discount'
import { evaluateStaffOrderGifts } from '@/lib/staff-order-gifts'
import { calculateVatForModel, giftLineDiscounts, NEW_ORDER_VAT_MODEL, resolveVatModel } from '@/lib/tax'

const ORDER_STATUS_VALUES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'] as const

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireAdminPermission('orders.read')
    if (user instanceof NextResponse) return user

    const { searchParams } = req.nextUrl
    const search = searchParams.get('search')?.trim() || ''
    const payment = searchParams.get('payment') || ''
    const deliveryMethod = searchParams.get('deliveryMethod') || ''
    const statusParam = searchParams.get('status') || ''
    const status = (ORDER_STATUS_VALUES as readonly string[]).includes(statusParam) ? statusParam : ''
    const sortField = searchParams.get('sort') === 'total' ? 'total' : 'createdAt'
    const sortDir = searchParams.get('dir') === 'asc' ? 'asc' : 'desc'
    const { skip, take } = parseOffsetPagination(searchParams, { defaultTake: 50, maxTake: 200 })

    // Imported nopCommerce history is not listed (search, filters, count, pagination and the
    // CSV export all go through this `where`); it stays in "My orders" of the customers and in
    // the admin customer profile, which asks for it explicitly with history=all.
    const includeHistory = searchParams.get('history') === 'all'
    const where: Record<string, unknown> = includeHistory ? {} : { AND: [NEW_SHOP_ORDER_WHERE] }

    if (search) {
      where.OR = [
        { email: { contains: search, mode: 'insensitive' } },
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { id: { contains: search, mode: 'insensitive' } },
      ]
    }

    if (payment) where.paymentStatus = payment
    if (deliveryMethod) where.deliveryMethod = deliveryMethod

    // OrderStatusRecord is sparse (no row = 'pending', same fallback used
    // everywhere else) so a status filter is resolved as an id set first,
    // rather than joined directly into the Prisma `where`.
    if (status) {
      const matchingIds = await prisma.$queryRaw<{ id: string }[]>`
        SELECT o.id
        FROM "Order" o
        LEFT JOIN "OrderStatusRecord" osr ON osr."orderId" = o.id
        WHERE COALESCE(osr.status, 'pending') = ${status}
      `
      where.id = { in: matchingIds.map((row) => row.id) }
    }

    const [orders, total] = await Promise.all([
      prisma.order.findMany({
        where,
        orderBy: { [sortField]: sortDir },
        skip,
        take,
      }),
      prisma.order.count({ where }),
    ])
    const orderIds = orders.map((order) => order.id)
    const [statusRows, noteRows, operationalExceptions] = orderIds.length > 0
      ? await Promise.all([
          prisma.orderStatusRecord.findMany({ where: { orderId: { in: orderIds } } }),
          prisma.orderNote.findMany({ where: { orderId: { in: orderIds } } }),
          prisma.orderOperationalException.findMany({
            where: { orderId: { in: orderIds }, status: 'open' },
            select: { orderId: true, code: true, productIds: true, firstSeenAt: true, occurrences: true },
          }),
        ])
      : [[], [], []]
    const statuses = Object.fromEntries(statusRows.map((row) => [row.orderId, row.status]))
    const notes = Object.fromEntries(noteRows.map((row) => [row.orderId, row.note]))
    const exceptionsByOrder = operationalExceptions.reduce<Record<string, typeof operationalExceptions>>((groups, row) => {
      ;(groups[row.orderId] ??= []).push(row)
      return groups
    }, {})

    const shortfallOrderIds = operationalExceptions.filter((row) => row.code === ORDER_BONUS_SHORTFALL).map((row) => row.orderId)
    const bonusShortfalls = await readOrderBonusShortfalls(prisma, shortfallOrderIds)
    const damagedProductIds = productIdsForDamagedOrderItems(orders.map((row) => row.items))
    const titleRows = damagedProductIds.length > 0
      ? await prisma.product.findMany({
          where: { id: { in: damagedProductIds } },
          select: { id: true, title: true },
        })
      : []
    const catalogTitles = new Map(titleRows.map((product) => [product.id, product.title]))
    const customerNumbers = await getInvoiceCustomerNumbers(orders)

    const mapped = orders.map((row) => ({
      ...row,
      vatModel: resolveVatModel(row),
      ...(customerNumbers[row.id] ? { customerCardNumber: customerNumbers[row.id] } : {}),
      items: repairOrderItemTitles(row.items, catalogTitles),
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      operationalExceptions: (exceptionsByOrder[row.id] ?? []).map((exception) => ({
        ...exception,
        firstSeenAt: exception.firstSeenAt.toISOString(),
      })),
      bonusShortfall: bonusShortfalls.get(row.id) ?? null,
    }))

    return NextResponse.json({ orders: mapped, total, statuses, notes })
  } catch (e) {
    logApiError("[admin/orders GET]", e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

// POST /api/admin/orders — staff-entered manual order (phone/in-store sale, etc).
// Unlike public checkout, the admin may override a line item's unit price, but
// every other money field (subtotal/discount/delivery/total) is still
// recomputed server-side, never trusted from the client.
export async function POST(req: NextRequest): Promise<NextResponse> {
  const correlationId = getCorrelationId(req)
  const user = await requireAdminPermission('orders.update')
  if (user instanceof NextResponse) return user

  const parsed = adminOrderCreateSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_order', issues: parsed.error.issues }, { status: 400 })
  }
  const input = parsed.data

  try {
    const products = await prisma.product.findMany({
      where: { id: { in: input.items.map((i) => i.id) } },
      select: { id: true, title: true, brand: true, image: true, category: true, rating: true, stock: true, isDeleted: true },
    })
    const byId = new Map(products.map((p) => [p.id, p]))
    const missing = input.items.filter((i) => !byId.get(i.id) || byId.get(i.id)!.isDeleted).map((i) => i.id)
    if (missing.length > 0) {
      return NextResponse.json({ error: 'invalid_items', items: missing }, { status: 400 })
    }

    const items = input.items.map((i) => {
      const p = byId.get(i.id)!
      return {
        id: p.id, title: p.title, brand: p.brand, image: p.image ?? '', category: p.category,
        price: i.unitPrice, rating: p.rating ?? 0, stock: p.stock, quantity: i.quantity,
      }
    })

    const subtotal = Math.round(items.reduce((s, i) => s + i.price * i.quantity, 0) * 100) / 100
    // The same gift campaigns as in the shop. Like a promo code there, the manual discount does
    // not add up with a gift: the larger one applies.
    const gift = await evaluateStaffOrderGifts(input.items)
    if (input.expectedGiftDiscount !== undefined && toCents(input.expectedGiftDiscount) !== toCents(gift.discount)) {
      return NextResponse.json({ error: 'gift_discount_changed', discount: gift.discount }, { status: 409 })
    }
    const manualDiscount = Math.min(input.discount, subtotal)
    const giftApplies = gift.discount > manualDiscount
    const discount = giftApplies ? gift.discount : manualDiscount
    const manualShares = splitDiscount(discount, items, items.map((_, index) => index))
    const shippingSettings = await getShippingSettings()
    const destination = validateOrderDelivery(input, shippingSettings)
    const delivery = calcDeliveryFee(input.deliveryMethod, subtotal - discount, input.country, shippingSettings)
    const total = Math.max(0, Math.round((subtotal - discount + delivery) * 100) / 100)
    const gifts = giftApplies ? giftLineDiscounts(items.length, gift.lineDiscounts, gift.giftRules) : []
    const tax = calculateVatForModel(NEW_ORDER_VAT_MODEL, {
      subtotal,
      lines: items.map((item, index) => ({ price: item.price, quantity: item.quantity, giftDiscount: gifts[index] })),
      discount, delivery,
    })

    const findCustomer = () => prisma.user.findFirst({
      where: { email: { equals: input.email, mode: 'insensitive' } },
      select: { id: true, companyId: true },
    })
    const existingCustomer = await findCustomer()

    const orderBase: Omit<ServerOrder, 'id'> = {
      createdAt: new Date().toISOString(),
      items: giftApplies ? items.map((item, index) => withCampaignSplit(item, index, gift))
        // Staff give a manual discount or a promo percentage on the whole order.
        : items.map((item, index) => withDiscountShare(item, manualShares?.[index])),
      subtotal,
      tax,
      vatModel: NEW_ORDER_VAT_MODEL,
      delivery,
      paymentMethod: input.paymentMethod,
      promoCode: giftApplies ? undefined : input.promoCode,
      discount,
      total,
      firstName: input.firstName,
      lastName: input.lastName ?? '',
      email: input.email,
      phone: input.phone ?? '',
      ...destination,
      paymentStatus: input.paymentStatus,
      paymentProvider: 'manual',
      stockReservationStatus: 'committed',
      userId: existingCustomer?.id,
      companyId: existingCustomer?.companyId ?? undefined,
    }

    // Staff typed every unit price: customer sellability (ERP B2B price) does not apply here.
    const createOptions = { staffPricedSale: true, notificationSource: 'admin', notificationCorrelationId: correlationId } as const
    let created: Awaited<ReturnType<typeof createServerOrder>>
    try {
      created = await createServerOrder(orderBase, undefined, createOptions)
    } catch (e) {
      // The customer looked up above was merged into another account meanwhile (nothing was
      // written): look the email up again, it now belongs to the kept account.
      if (!isAccountOwnerMissing(e)) throw e
      const current = await findCustomer()
      created = await createServerOrder({ ...orderBase, userId: current?.id, companyId: current?.companyId ?? undefined }, undefined, createOptions)
    }
    // Runs after this response, i.e. after the status/note/audit write below.
    scheduleImmediateAdminOrderNotification(created.id, correlationId)

    // Staff already processed this sale, so it starts confirmed (not pending)
    // and, unlike a status transition on an existing order, this can't fail
    // the create - the order row already exists at this point.
    let metaWarning: string | undefined
    try {
      await prisma.$transaction(async (tx) => {
        await tx.orderStatusRecord.create({ data: { orderId: created.id, status: 'confirmed' } })
        if (input.notes) {
          await tx.orderNote.create({ data: { orderId: created.id, note: input.notes } })
        }
        await appendServerAudit(tx, req, user, {
          action: 'order.created', entityType: 'order', entityId: created.id,
          entityTitle: `${created.firstName} ${created.lastName}`.trim(),
          after: { total: created.total, items: created.items.length, paymentMethod: created.paymentMethod },
          details: `Ручное создание заказа на ${created.total.toFixed(2)} €`,
        })
      })
    } catch (metaError) {
      logApiError("[admin/orders POST meta]", metaError)
      metaWarning = 'order_saved_status_note_failed'
    }

    return NextResponse.json({ order: created, ...(metaWarning ? { warning: metaWarning } : {}) }, { status: 201 })
  } catch (error) {
    if (error instanceof PricingComplexityError) return NextResponse.json({ error: error.message }, { status: 422 })
    if (error instanceof CheckoutMaintenanceError) return NextResponse.json({ error: 'checkout_maintenance' }, { status: 503 })
    if (error instanceof OrderDeliveryError) return NextResponse.json({ error: error.message }, { status: 400 })
    if (error instanceof InsufficientStockError) {
      return NextResponse.json({ error: 'insufficient_stock', items: error.items }, { status: 409 })
    }
    if (error instanceof PromoCodeUsageLimitError) {
      return NextResponse.json({ error: 'promo_code_usage_limit' }, { status: 409 })
    }
    logApiError("[admin/orders POST]", error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const user = await requireAdminPermission('orders.update')
  if (user instanceof NextResponse) return user

  const parsed = adminOrderUpdateSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_order_update', issues: parsed.error.issues }, { status: 400 })
  }

  try {
    const { orderId, ...input } = parsed.data
    const order = await updateServerOrderByAdmin(orderId, input, user, req)
    return NextResponse.json({ order })
  } catch (error) {
    if (error instanceof AdminOrderUpdateError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'insufficient_stock' ? 409 : 422
      return NextResponse.json({ error: error.code, message: error.message }, { status })
    }
    logApiError("[admin/orders PATCH]", error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const user = await requireAdminPermission('orders.update')
  if (user instanceof NextResponse) return user

  const parsed = z.string().trim().min(1).max(100).safeParse(req.nextUrl.searchParams.get('orderId'))
  if (!parsed.success) return NextResponse.json({ error: 'invalid_order_id' }, { status: 400 })
  const orderId = parsed.data

  try {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`
      const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, firstName: true, lastName: true } })
      if (!order) return 'not_found' as const
      const status = await tx.orderStatusRecord.findUnique({ where: { orderId }, select: { status: true } })
      if (status?.status !== 'cancelled') return 'not_cancelled' as const
      const [invoices, returns, allocations] = await Promise.all([
        tx.invoice.count({ where: { orderId } }),
        tx.returnRequest.count({ where: { orderId } }),
        stockLedgerFlags().ledgerEnabled ? tx.stockAllocation.count({ where: { orderId } }) : Promise.resolve(0),
      ])
      if (invoices > 0 || returns > 0 || allocations > 0) return 'related_records' as const
      await appendServerAudit(tx, req, user, {
        action: 'order.deleted', entityType: 'order', entityId: orderId,
        entityTitle: `${order.firstName} ${order.lastName}`.trim(), before: { status: 'cancelled' },
      })
      await tx.promoCodeRedemption.deleteMany({ where: { orderId } })
      await tx.bonusTransaction.updateMany({ where: { orderId }, data: { orderId: null } })
      await tx.orderNote.deleteMany({ where: { orderId } })
      await tx.orderStatusRecord.deleteMany({ where: { orderId } })
      // The outbox FK is ON DELETE RESTRICT; a cancelled order needs no admin email.
      await tx.orderNotificationOutbox.deleteMany({ where: { orderId } })
      await tx.order.delete({ where: { id: orderId } })
      return 'deleted' as const
    })
    if (result === 'not_found') return NextResponse.json({ error: 'order_not_found' }, { status: 404 })
    if (result === 'not_cancelled') return NextResponse.json({ error: 'order_must_be_cancelled' }, { status: 409 })
    if (result === 'related_records') return NextResponse.json({ error: 'order_has_related_records' }, { status: 409 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    logApiError('[admin/orders DELETE]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
