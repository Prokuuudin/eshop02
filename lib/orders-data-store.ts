import { assertGrinsCheckoutOpen } from './grins-import-maintenance'
import { lockAccountOwner } from '@/lib/account-owner-lock'
import { validateOrderDelivery } from './validate-order-delivery'
import { Prisma } from '@/generated/prisma/client'
import { calcDeliveryFee } from './delivery'
import { getShippingSettings } from './shipping-settings-server'
import { prisma } from '@/lib/prisma'
import type { NextRequest } from 'next/server'
import type { Order as PrismaOrder } from '@/generated/prisma/client'
import type { ServerUser } from '@/lib/server-auth'
import { toNum } from '@/lib/decimal'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import { calculateOrderVat, extractVat, giftDiscountOf, isOrderTaxIncluded, orderVat } from '@/lib/tax'
import { appendServerAudit } from '@/lib/server-audit'
import { consumeBonusLots, expireBonusPoints } from '@/lib/bonus-ledger'
import { lockOrderBonusUser, reconcileOrderBonus } from '@/lib/order-bonus'
import { pointsToEuros } from '@/lib/bonus-program'
import type { AdminOrderUpdateInput, PrepareOrder, ServerOrder, ServerOrderItem, ServerPaymentStatus } from '@/lib/orders-data-types'
import { CheckoutKeyReusedError } from '@/lib/checkout-idempotency'
import { AdminOrderUpdateError, ExistingCheckoutOrderError, InsufficientBonusPointsError, InsufficientStockError, PromoCodeUsageLimitError } from '@/lib/orders-data-types'
import { buildOrderData, buildOrderItemSnapshot, copyCampaignSplit, mapDbToServerOrder, withCampaignSplit, withDiscountShare, type CampaignSplit } from '@/lib/orders-data-mapping'
import { findCampaignProducts, isGiftRule, isSecondItemCampaign, readPromoCampaigns, toPromotionRule } from '@/lib/promo-campaigns'
import { allocatePromotions, type PromotionRule, type PromotionTerm } from '@/lib/promotion-allocation'
import { buyXGetYGroupKey } from '@/lib/buy-x-get-y'
import { buildVariantKey, resolveVariantsForSale, variantUnitPrice } from '@/lib/product-variants'
import { buildLineKey } from '@/lib/cart-store'
import { companyPromoRefusal, resolveLineItems } from '@/lib/server-pricing'
import { splitDiscount } from '@/lib/discount-split'
import { isSecondItemProductEligible, toCents } from '@/lib/second-item-discount'
import { getValidOldPrice } from '@/lib/product-campaign-price'
import { hasLegacyPaymentMethod } from '@/lib/order-origin'
import { getOrderPickupStore } from '@/lib/order-address'
import {
  adjustOrderStock,
  assertNoAwaitingAllocation,
  commitOrderAllocations,
  releaseOrderStock,
  StockLedgerError,
  recordOrderAllocations,
  takeOrderStock,
  tryHoldOrderStock,
} from '@/lib/stock-ledger'
import { logOperationalEvent } from '@/lib/observability'
import {
  enqueueAdminOrderNotification,
  type AdminOrderNotificationSource,
} from '@/lib/order-admin-notification-outbox'

export type { AdminOrderUpdateInput, PrepareOrder, ServerOrder, ServerOrderItem, ServerOrderLegalDetails, ServerPaymentStatus } from '@/lib/orders-data-types'
export { AdminOrderUpdateError, ExistingCheckoutOrderError, InsufficientBonusPointsError, InsufficientStockError, PromoCodeUsageLimitError } from '@/lib/orders-data-types'

// Order ids are sequential — never expose or mutate another customer's order (PII / IDOR).
// Admin, the order's own account (userId), or a legacy/guest order's matching email may access it.
/**
 * The owner of an order is its userId. E-mail never grants access: Order.email is typed in at
 * checkout and User.email can be changed by the account holder, so matching them would hand
 * another person's order to whoever sets that address. Orders without a userId stay staff-only.
 */
export function canAccessOrder(
  order: Pick<ServerOrder, 'userId'>,
  caller: ServerUser | null
): boolean {
  if (!caller) return false
  if (caller.platformRole === 'admin') return true
  return Boolean(order.userId) && order.userId === caller.id
}

export type CreateOrderOptions = {
  /**
   * Staff-entered sale (admin manual order): the admin typed every unit price, so the
   * customer sellability rule (active + valid ERP B2B price) is not applied — only
   * existence and stock are. Never set this for customer-initiated orders.
   */
  staffPricedSale?: boolean
  /** Safe routing metadata persisted with the transactional admin-email outbox event. */
  notificationSource?: AdminOrderNotificationSource
  notificationCorrelationId?: string
  /** Whether the order found under the same checkout key is the one this request asks for. Default: same owner. */
  isSameCheckout?: (existing: ServerOrder) => boolean
  /** API key order with a promo code: personal limits are counted for this company, see companyPromoRefusal. */
  promoCompanyId?: string
}

/** Namespaces of transaction-scoped advisory locks, next to 602519-602522 of the mailings. */
const ORDER_NUMBER_LOCK = 602523
const CHECKOUT_KEY_LOCK = 602524
const COMPANY_PROMO_LOCK = 602525

/**
 * Orders placed together queue for a connection and for the order number; the default limits
 * (2 s to start, 5 s to finish) would turn that queue into lost orders.
 */
const CREATE_ORDER_LIMITS = { maxWait: 10_000, timeout: 20_000 }

/**
 * Create the order row plus its side effects (stock, promo usage, bonus balance) atomically.
 * Lock order: checkout key, company promo (API only), owner, products, promo code, order number. The number is taken last:
 * everything that can wait or fail is done by then, so orders queue only for the final inserts.
 */
const createOrderWithSideEffects = async (presetId: string | undefined, initialOrder: Omit<ServerOrder, 'id'>, prepare?: PrepareOrder, options: CreateOrderOptions = {}): Promise<PrismaOrder> => {
  await assertGrinsCheckoutOpen(prisma)
  return prisma.$transaction(async (tx) => {
    // A repeated request waits here for the first one and then sees its order, before its own
    // pricing could be refused for the points, promo use or stock the first one has just taken.
    if (initialOrder.checkoutKey) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CHECKOUT_KEY_LOCK}::int, hashtext(${initialOrder.checkoutKey}))`
      const existing = await tx.order.findUnique({ where: { checkoutKey: initialOrder.checkoutKey } })
      if (existing) throw new ExistingCheckoutOrderError(mapDbToServerOrder(existing))
    }
    // Parallel API orders of one company price their codes one after another: each sees what the
    // previous one used, also when the codes differ ("first order only").
    if (options.promoCompanyId) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${COMPANY_PROMO_LOCK}::int, hashtext(${options.promoCompanyId}))`
    }
    // Order.userId and PromoCodeRedemption.userId have no foreign key: lock the owner like an FK
    // would, so an account merge cannot leave this order pointing at a deleted account.
    if (initialOrder.userId) await lockAccountOwner(tx, initialOrder.userId)
    await assertGrinsCheckoutOpen(tx, true)
    if (initialOrder.userId) await expireBonusPoints(tx, initialOrder.userId)
    const currentUser = initialOrder.userId
      ? await tx.user.findUnique({ where: { id: initialOrder.userId }, select: { bonusPoints: true } })
      : null
    const order = prepare ? await prepare(tx, currentUser?.bonusPoints ?? null) : initialOrder
    const spent = Math.max(0, Math.round(order.bonusSpent ?? 0))

    // The balance used for pricing and the conditional debit live in this transaction.
    // If another checkout spends the same points first, this update matches zero rows and
    // the entire order (including its discounted total) is rolled back.
    if (order.userId && spent > 0) {
      const debit = await tx.user.updateMany({
        where: { id: order.userId, bonusPoints: { gte: spent } },
        data: { bonusPoints: { decrement: spent } },
      })
      if (debit.count !== 1) throw new InsufficientBonusPointsError()
      await consumeBonusLots(tx, order.userId, spent)
    }

    // Decrement stock for each item. updateMany's where clause is the actual guard — if
    // it matches 0 rows the product is missing, deleted, inactive, has no valid B2B price
    // (customer orders) or doesn't have enough stock. That must fail the whole order,
    // not silently create it with unaccounted-for items.
    const stock = await takeOrderStock(tx, { items: order.items, customerSellability: !options.staffPricedSale }).catch((error) => {
      if (error instanceof StockLedgerError && error.code === 'insufficient_stock') throw new InsufficientStockError(error.productIds)
      throw error
    })
    if (!stock.held) throw new InsufficientStockError(stock.insufficientProductIds)
    const promoCodeId = order.promoCode ? await claimPromoUse(tx, order.promoCode, order, options.promoCompanyId) : undefined

    const id = presetId ?? await takeNextOrderId(tx)
    const created = await tx.order.create({ data: { id, ...buildOrderData(order) } })

    if (order.userId && spent > 0) {
      await tx.bonusTransaction.create({
        data: {
          userId: order.userId,
          orderId: created.id,
          type: 'order_spend',
          points: -spent,
          balanceAfter: (currentUser?.bonusPoints ?? spent) - spent,
          reason: `Order ${created.id}`,
        },
      })
    }

    await recordOrderAllocations(tx, {
      orderId: created.id,
      status: order.stockReservationStatus === 'reserved' ? 'reserved' : 'committed',
      eventPrefix: `order:${created.id}:created`,
    }, stock.allocations)

    if (promoCodeId) {
      await tx.promoCodeRedemption.create({ data: {
        promoCodeId,
        orderId: created.id,
        userId: order.userId ?? null,
        email: order.email.toLowerCase(),
        discount: order.discount,
      } })
    }

    // Points are not earned here: `bonusEarned` is only a forecast. They are credited when
    // the payment is confirmed (reconcileOrderBonus in updateServerOrderPayment).

    await enqueueAdminOrderNotification(tx, {
      orderId: created.id,
      source: options.notificationSource ?? 'checkout',
      correlationId: options.notificationCorrelationId,
    })

    return created
  }, CREATE_ORDER_LIMITS)
}

/**
 * Atomically reserve a promo use. The pricing lookup happens in this same transaction, but this
 * conditional update is the concurrency guard: only one checkout can claim the final available use.
 */
async function claimPromoUse(tx: ExtendedTransactionClient, promoCode: string, customer: { userId?: string; email: string }, companyId?: string): Promise<string> {
  const code = promoCode.toUpperCase()
  const promoUse = await tx.promoCode.updateMany({
    where: {
      code,
      active: true,
      OR: [{ maxUses: null }, { usedCount: { lt: tx.promoCode.fields.maxUses } }],
    },
    data: { usedCount: { increment: 1 } },
  })
  if (promoUse.count !== 1) throw new PromoCodeUsageLimitError()
  const promo = await tx.promoCode.findFirst({ where: { code, active: true }, select: { id: true, perUserLimit: true, firstOrderOnly: true } })
  if (!promo) throw new PromoCodeUsageLimitError()
  if (companyId) {
    // The site does not take the company lock: a colleague may have ordered there since the pricing.
    if (await companyPromoRefusal(promo, companyId, tx)) throw new PromoCodeUsageLimitError()
  } else if (promo.perUserLimit) {
    const identity = customer.userId ? { userId: customer.userId } : { email: customer.email.toLowerCase() }
    const priorUses = await tx.promoCodeRedemption.count({ where: { promoCodeId: promo.id, ...identity } })
    if (priorUses >= promo.perUserLimit) throw new PromoCodeUsageLimitError()
  }
  return promo.id
}

const isUniqueConflict = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002'

/**
 * Next sequential order id: max existing numeric id + 1 (starting from 1001). The lock is held until
 * the order commits, so the next order reads a maximum that already contains this one.
 */
async function takeNextOrderId(tx: ExtendedTransactionClient): Promise<string> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ORDER_NUMBER_LOCK}::int, 0)`
  const rows = await tx.$queryRaw<Array<{ max: bigint | number | null }>>`
    SELECT MAX(CAST(id AS BIGINT)) AS max FROM "Order" WHERE id ~ '^[0-9]+$'
  `
  const max = rows[0]?.max
  const maxNum = max == null ? 1000 : Number(max)
  return String(Math.max(maxNum, 1000) + 1)
}

/** The order a failed attempt left under its checkout key; a failed lookup must not hide the first error. */
async function findCheckoutOrder(error: unknown, checkoutKey: string | undefined): Promise<ServerOrder | null> {
  if (error instanceof ExistingCheckoutOrderError) return error.order
  if (!checkoutKey) return null
  const row = await prisma.order.findUnique({ where: { checkoutKey } }).catch(() => null)
  return row ? mapDbToServerOrder(row) : null
}

/**
 * Create a new order under a server-generated id. The id is never taken from the client:
 * per-browser counters collide across customers and would silently overwrite foreign orders.
 * Only a writer that skips the number lock (an older release during a deploy) can still win the
 * generated id — retry with a fresh one.
 */
export const createServerOrder = async (order: Omit<ServerOrder, 'id'>, prepare?: PrepareOrder, options: CreateOrderOptions = {}): Promise<ServerOrder> => {
  const isSameCheckout = options.isSameCheckout ?? ((existing: ServerOrder) => existing.userId === order.userId)
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const row = await createOrderWithSideEffects(undefined, order, prepare, options)
      return mapDbToServerOrder(row)
    } catch (e) {
      const existing = await findCheckoutOrder(e, order.checkoutKey)
      if (existing) throw isSameCheckout(existing) ? new ExistingCheckoutOrderError(existing) : new CheckoutKeyReusedError()
      if (!isUniqueConflict(e)) throw e
      lastError = e
    }
  }
  throw lastError
}

/** Upsert by a caller-supplied id — used by the key-protected v1 API, not the public checkout. */
export const createOrUpdateServerOrder = async (order: ServerOrder): Promise<ServerOrder> => {
  const existing = await prisma.order.findUnique({ where: { id: order.id } })

  const row = existing
    ? await prisma.order.update({ where: { id: order.id }, data: buildOrderData(order) })
    : await createOrderWithSideEffects(order.id, order)

  return mapDbToServerOrder(row)
}

export const getServerOrderById = async (orderId: string): Promise<ServerOrder | null> => {
  const row = await prisma.order.findUnique({ where: { id: orderId } })
  return row ? mapDbToServerOrder(row) : null
}

type ReservationTx = ExtendedTransactionClient

async function releaseReservation(
  tx: ReservationTx,
  orderId: string,
  extraWhere: { stockReservedUntil?: { lte: Date } } = {},
): Promise<boolean> {
  // The expired scan is only a candidate list. Admin edits can change items while
  // a cleaner waits, so acquire the same Order lock as edit/payment, then reread.
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, items: true } })
  if (!order) return false
  const released = await tx.order.updateMany({
    where: { id: orderId, stockReservationStatus: 'reserved', ...extraWhere },
    data: { stockReservationStatus: 'released', stockReleasedAt: new Date(), stockReservedUntil: null },
  })
  if (released.count !== 1) return false

  await releaseOrderStock(tx, {
    orderId: order.id,
    items: order.items as ServerOrderItem[],
    reason: extraWhere.stockReservedUntil ? 'expired' : 'failed',
    reservedOnly: true,
  })
  return true
}

export async function applyOrderReservationPaymentState(
  tx: ReservationTx,
  orderId: string,
  paymentStatus: ServerPaymentStatus,
): Promise<{ latePaymentStockUnavailable: boolean; productIds: string[] }> {
  const unchanged = { latePaymentStockUnavailable: false, productIds: [] as string[] }
  if (paymentStatus === 'paid') {
    const committed = await tx.order.updateMany({
      where: { id: orderId, stockReservationStatus: 'reserved' },
      data: { stockReservationStatus: 'committed', stockReservedUntil: null },
    })
    if (committed.count === 1) {
      await commitOrderAllocations(tx, orderId)
      return unchanged
    }
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, items: true, stockReservationStatus: true },
    })
    if (!order || order.stockReservationStatus === 'committed') return unchanged
    if (order.stockReservationStatus === 'released') {
      const hold = await tryHoldOrderStock(tx, {
        orderId,
        items: order.items as ServerOrderItem[],
        status: 'committed',
        eventPrefix: `order:${orderId}:late-payment`,
      })
      if (!hold.held) return { latePaymentStockUnavailable: true, productIds: hold.insufficientProductIds }
      const reacquired = await tx.order.updateMany({
        where: { id: orderId, stockReservationStatus: 'released' },
        data: { stockReservationStatus: 'committed', stockReservedUntil: null, stockReleasedAt: null },
      })
      if (reacquired.count !== 1) throw new Error('late_payment_order_state_changed')
      return unchanged
    }
    return unchanged
  }
  if (paymentStatus === 'failed') {
    await releaseReservation(tx, orderId)
  }
  return unchanged
}

/** Opportunistic cleanup; the conditional transition makes concurrent cleaners idempotent. */
export async function releaseExpiredStockReservations(now = new Date()): Promise<number> {
  const expired = await prisma.order.findMany({
    where: { stockReservationStatus: 'reserved', stockReservedUntil: { lte: now } },
    select: { id: true },
    take: 50,
  })
  let count = 0
  for (const order of expired) {
    const released = await prisma.$transaction((tx) =>
      releaseReservation(tx, order.id, { stockReservedUntil: { lte: now } }))
    if (released) count += 1
  }
  return count
}

export const updateServerOrderPayment = async (
  orderId: string,
  updates: Partial<Pick<ServerOrder, 'paymentStatus' | 'paymentProvider' | 'paymentSessionId'>>,
  evidence?: { sessionId: string; amount?: number; amountPaid?: number; currency?: string },
  audit?: { actor: ServerUser; request: NextRequest },
): Promise<ServerOrder | null> => {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`
    const existing = await tx.order.findUnique({ where: { id: orderId } })
    if (!existing) return { row: null, latePaymentStockUnavailable: false, productIds: [] as string[] }
    if (updates.paymentProvider === 'paysera') {
      if (!evidence?.sessionId || existing.paymentMethod !== 'paysera' || evidence.sessionId !== existing.paymentSessionId) {
        throw new Error('invalid_payment_session')
      }
      if (updates.paymentStatus === 'paid' && (evidence.currency !== 'EUR'
        || evidence.amount !== Math.round(toNum(existing.total) * 100)
        || evidence.amountPaid !== evidence.amount)) throw new Error('invalid_payment_amount')
    }
    // `paid` is terminal: a duplicate verified callback is idempotent and a delayed
    // cancel/failure/expiry must never downgrade it or release its committed stock.
    // `refunded` (a confirmed full refund) is terminal as well: no gateway event may reopen it.
    if (existing.paymentStatus === 'paid' || existing.paymentStatus === 'refunded') {
      return { row: existing, latePaymentStockUnavailable: false, productIds: [] as string[] }
    }
    // Customer row before any Product lock (same order as checkout) for the bonus ledger.
    await lockOrderBonusUser(tx, existing.userId)
    // A verified payment that arrives after the reservation expired is still recorded
    // as paid (approved Stock Ledger semantics). applyOrderReservationPaymentState
    // re-holds the stock or reports late_payment_stock_unavailable for staff.
    let reservation = { latePaymentStockUnavailable: false, productIds: [] as string[] }
    if (updates.paymentStatus) {
      reservation = await applyOrderReservationPaymentState(tx, orderId, updates.paymentStatus)
    }
    const row = await tx.order.update({
      where: { id: orderId },
      data: {
        paymentStatus: updates.paymentStatus ?? undefined,
        paymentProvider: updates.paymentProvider ?? undefined,
        paymentSessionId: updates.paymentSessionId ?? undefined,
      },
    })
    const paymentChanged = (
      (updates.paymentStatus !== undefined && updates.paymentStatus !== existing.paymentStatus)
      || (updates.paymentProvider !== undefined && updates.paymentProvider !== existing.paymentProvider)
    )
    if (updates.paymentStatus !== undefined && updates.paymentStatus !== existing.paymentStatus) {
      await reconcileOrderBonus(tx, orderId, {
        trigger: updates.paymentStatus === 'paid' ? 'payment_confirmed' : 'payment_status_changed',
        actorUserId: audit?.actor.id,
      })
    }
    if (audit && paymentChanged) {
      await appendServerAudit(tx, audit.request, audit.actor, {
        action: 'order.payment_status_updated',
        entityType: 'order',
        entityId: orderId,
        before: {
          paymentStatus: existing.paymentStatus,
          paymentProvider: existing.paymentProvider,
        },
        after: {
          paymentStatus: row.paymentStatus,
          paymentProvider: row.paymentProvider,
        },
      })
    }
    if (reservation.latePaymentStockUnavailable) {
      await tx.orderOperationalException.upsert({
        where: { orderId_code: { orderId, code: 'late_payment_stock_unavailable' } },
        create: {
          orderId,
          code: 'late_payment_stock_unavailable',
          productIds: reservation.productIds,
          paymentProvider: updates.paymentProvider ?? existing.paymentProvider,
        },
        update: {
          lastSeenAt: new Date(),
          occurrences: { increment: 1 },
          productIds: reservation.productIds,
          paymentProvider: updates.paymentProvider ?? existing.paymentProvider,
        },
      })
    }
    return { row, ...reservation }
  })

  if (result.latePaymentStockUnavailable) {
    logOperationalEvent({
      event: 'late_payment_stock_unavailable',
      level: 'error',
      alert: true,
      orderId,
      productIds: result.productIds,
    })
  }
  return result.row ? mapDbToServerOrder(result.row) : null
}

/** Serialize gateway creation with admin edits, callbacks and reservation release. */
export async function createOrderPaymentSession(
  orderId: string,
  create: (order: ServerOrder) => Promise<{ payseraOrderId: string; paymentUrl?: string; paidEvidence?: { sessionId: string; amount: number; amountPaid: number; currency: string } }>,
): Promise<{ payseraOrderId: string; paymentUrl?: string; paidEvidence?: { sessionId: string; amount: number; amountPaid: number; currency: string }; order: ServerOrder }> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`
    const row = await tx.order.findUnique({ where: { id: orderId } })
    if (!row || row.paymentStatus === 'paid' || row.paymentMethod !== 'paysera') throw new Error('order_not_payable')
    if (!['reserved', 'committed'].includes(row.stockReservationStatus)
      || (row.stockReservationStatus === 'reserved' && (!row.stockReservedUntil || row.stockReservedUntil <= new Date()))) throw new Error('stock_reservation_expired')
    const payment = await create(mapDbToServerOrder(row))
    // A retry may reuse the stored Paysera order or create its first session, but it
    // must never replace an in-flight session. The paid webhook is bound to this id.
    if (row.paymentSessionId && payment.payseraOrderId !== row.paymentSessionId) {
      throw new Error('payment_session_conflict')
    }
    // The gateway call may outlive the reservation; do not expose that link.
    if (!payment.paidEvidence && row.stockReservationStatus === 'reserved'
      && (!row.stockReservedUntil || row.stockReservedUntil <= new Date())) throw new Error('stock_reservation_expired')
    await tx.order.update({ where: { id: orderId }, data: { paymentSessionId: payment.payseraOrderId } })
    return { ...payment, order: { ...mapDbToServerOrder(row), paymentSessionId: payment.payseraOrderId } }
  }, { timeout: 20_000 })
}

/**
 * Admin order editing is a single database transaction: lock the order, rebuild item
 * snapshots from authoritative catalog prices, apply the stock delta, update totals and
 * append the audit record. Client-calculated totals are deliberately not accepted.
 */
export async function updateServerOrderByAdmin(
  orderId: string,
  input: AdminOrderUpdateInput,
  admin: ServerUser,
  request: NextRequest,
): Promise<ServerOrder> {
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`
    const current = await tx.order.findUnique({ where: { id: orderId } })
    if (!current) throw new AdminOrderUpdateError('Order not found', 'not_found')
    const currentItems = current.items as ServerOrderItem[]
    const oldSubtotal = toNum(current.subtotal)
    const oldDiscount = toNum(current.discount)

    // An order of the old shop has VAT on top of net prices. Today's prices include VAT, so no
    // recalculation can be right for it: only the address may change, also after the payment.
    if (hasLegacyPaymentMethod(current) || !isOrderTaxIncluded({
      subtotal: oldSubtotal, discount: oldDiscount, delivery: toNum(current.delivery),
      tax: toNum(current.tax), total: toNum(current.total), bonusSpent: current.bonusSpent ?? undefined,
    })) {
      const sameLines = input.items.length === currentItems.length && input.items.every((item, index) =>
        item.id === currentItems[index].id && item.quantity === currentItems[index].quantity
        && !item.selectedVariants?.length
        && (item.variantLabel === undefined || item.variantLabel === currentItems[index].variantLabel))
      const changesLegacyPickup = current.deliveryMethod === 'pickup' && !current.deliveryLocation
        && getOrderPickupStore(current)?.id !== getOrderPickupStore({ ...current, address: input.address })?.id
      if (!sameLines || changesLegacyPickup || input.deliveryLocationId || input.deliveryLocation
        || (input.deliveryMethod && input.deliveryMethod !== current.deliveryMethod)
        || (input.pickupStoreId && input.pickupStoreId !== current.pickupStoreId)
        || (input.country && input.country !== current.country)) {
        throw new AdminOrderUpdateError('Products and delivery of an order imported from the old shop cannot be edited', 'imported_order_amounts')
      }
      const { address, city, postalCode } = input
      const updated = await tx.order.update({ where: { id: orderId }, data: { address, city, postalCode } })
      await appendServerAudit(tx, request, admin, {
        action: 'order.updated', entityType: 'order', entityId: orderId,
        entityTitle: `${current.firstName} ${current.lastName}`.trim(),
        before: { address: current.address, city: current.city, postalCode: current.postalCode },
        after: { address, city, postalCode },
      })
      return updated
    }
    const { deliveryMethod } = input
    if (!deliveryMethod) throw new AdminOrderUpdateError('Delivery method is required', 'invalid_item')

    if (current.paymentStatus === 'paid') {
      throw new AdminOrderUpdateError('Paid orders require a refund/adjustment workflow', 'paid_order')
    }
    if (current.stockReservationStatus === 'released') {
      throw new AdminOrderUpdateError('Released stock reservation cannot be edited', 'released_stock')
    }
    try {
      await assertNoAwaitingAllocation(tx, orderId)
    } catch (error) {
      if (error instanceof StockLedgerError && error.code === 'awaiting_grins_sync') {
        throw new AdminOrderUpdateError('Order has stock awaiting a fresh GrinS snapshot', 'awaiting_grins_sync')
      }
      throw error
    }

    const requestedIds = [...new Set(input.items.map((item) => item.id))]
    const products = await tx.product.findMany({
      where: { id: { in: requestedIds }, isDeleted: false, isActive: true },
    })
    const byId = new Map(products.map((product) => [product.id, product]))
    if (products.length !== requestedIds.length) {
      throw new AdminOrderUpdateError('One or more products are unavailable', 'invalid_item')
    }

    try {
      await adjustOrderStock(tx, {
        orderId,
        oldItems: currentItems,
        newItems: input.items,
        allocationStatus: current.stockReservationStatus === 'reserved' ? 'reserved' : 'committed',
        customerSellability: false,
      })
    } catch (error) {
      if (error instanceof StockLedgerError && error.code === 'insufficient_stock') {
        throw new AdminOrderUpdateError(`Insufficient stock for ${error.productIds.join(', ')}`, 'insufficient_stock')
      }
      throw error
    }

    const rebuiltItems: ServerOrderItem[] = input.items.map((item) => {
      const product = byId.get(item.id)!
      const basePrice = toNum(product.price)
      // An ordered line keeps its options and what they cost then, whatever the product offers now.
      // The admin form names a line stored without a key by its position, so such a line is only
      // known by its product.
      const ordered = currentItems.find((before) => before.id === item.id && before.lineKey && before.lineKey === item.lineKey)
      const isOrdered = ordered !== undefined || (!item.selectedVariants?.length && currentItems.some((before) => before.id === item.id && !before.lineKey))
      // Options of a line staff add are resolved and priced from the product.
      const selectedVariants = isOrdered
        ? ordered?.selectedVariants ?? []
        : resolveVariantsForSale({ price: basePrice, technicalSpecs: product.technicalSpecs }, item.selectedVariants)
      if (!selectedVariants) {
        throw new AdminOrderUpdateError(`Choose an available option of "${product.title}"`, 'invalid_variant')
      }
      const added = !isOrdered && selectedVariants.length > 0
      return buildOrderItemSnapshot(product, {
        quantity: item.quantity,
        price: variantUnitPrice(basePrice, selectedVariants),
        lineKey: added ? buildLineKey(product.id, selectedVariants) : item.lineKey,
        variantLabel: added ? selectedVariants.map(({ groupName, value }) => `${groupName}: ${value}`).join(', ') : ordered?.variantLabel ?? item.variantLabel,
        selectedVariants,
      })
    })
    // Returns and campaigns tell the lines of a product apart by their key.
    const linesOf = (lines: ServerOrderItem[], key: string) => lines.filter((line) => line.lineKey === key).length
    if (rebuiltItems.some(({ lineKey, selectedVariants }) => lineKey && selectedVariants?.length && linesOf(rebuiltItems, lineKey) > Math.max(1, linesOf(currentItems, lineKey)))) {
      throw new AdminOrderUpdateError('The same product option is listed twice', 'invalid_item')
    }
    const subtotal = Math.round(rebuiltItems.reduce((sum, item) => sum + item.price * item.quantity, 0) * 100) / 100
    // The per-line campaign split is only still true while the lines and their prices are
    // exactly the ones it was computed for (e.g. a delivery-only edit).
    const linesUnchanged = rebuiltItems.length === currentItems.length && rebuiltItems.every((item, index) => {
      const before = currentItems[index]
      return before?.id === item.id && before.quantity === item.quantity
        && (before.lineKey ?? '') === (item.lineKey ?? '') && before.price === item.price
    })
    // Conditions stored with the order: an ended, changed or deleted campaign does not matter.
    const storedRules = new Map<string, PromotionRule>(currentItems.flatMap((item) =>
      [...item.promotionRules ?? [], ...item.promotionTerms ?? []].map((rule) => [rule.campaignId, rule] as const)))
    const secondItemCampaignIds = [...new Set(currentItems.flatMap((item) => (item.promotionId ? [item.promotionId] : [])))]
    let items = rebuiltItems
    let campaignDiscount: number | undefined
    /** All campaigns of the order again for the edited lines, as in the shop (lib/promotion-allocation.ts). */
    const recalculate = (rulesOf: (item: ServerOrderItem) => PromotionRule[], stored: boolean) => {
      const rules = rebuiltItems.map(rulesOf)
      const result = allocatePromotions(rebuiltItems.map((item, index) => ({
        index, key: buyXGetYGroupKey(item.id, buildVariantKey(item.selectedVariants)), quantity: item.quantity, price: item.price, rules: rules[index],
      })))
      const split: CampaignSplit = {
        lineDiscounts: result.lines.map(({ index, campaignId, discountedUnits, discountCents }) => ({ index, campaignId, discountedUnits, discount: discountCents / 100 })),
        ...(stored ? {
          giftRules: rules.map((own, index) => ({ index, rules: own.filter(isGiftRule) })),
          lineTerms: rules.map((own, index) => ({ index, terms: own.filter((rule): rule is PromotionTerm => !isGiftRule(rule)) })),
        } : {}),
      }
      items = rebuiltItems.map((item, index) => withCampaignSplit(item, index, split))
      campaignDiscount = result.discountCents / 100
    }
    if (linesUnchanged) {
      items = rebuiltItems.map((item, index) => copyCampaignSplit(item, currentItems[index]))
    } else if (storedRules.size > 0) {
      // Only a newly added product has to be looked up in the stored campaigns.
      const orderedIds = new Set(currentItems.map((item) => item.id))
      const added = rebuiltItems.filter((item) => !orderedIds.has(item.id))
      const eligible = added.length > 0
        ? await findCampaignProducts(await resolveLineItems(added.map(({ id, quantity, selectedVariants }) => ({ id, quantity, variantKey: buildVariantKey(selectedVariants) })), tx), [...storedRules.keys()], tx)
        : new Map<string, Set<string>>()
      recalculate(({ id }) => [...storedRules.values()].filter((rule) => orderedIds.has(id)
        ? currentItems.some((item) => item.id === id && [...item.promotionRules ?? [], ...item.promotionTerms ?? []].some((own) => own.campaignId === rule.campaignId))
        : eligible.get(rule.campaignId)?.has(id)), true)
    } else if (secondItemCampaignIds.length > 0) {
      // The whole discount of such an order is its second-item split. Scaling it would keep a
      // discount for a removed pair, so it is recalculated for the edited lines with the same
      // campaigns (their dates no longer matter: the order was placed while they ran).
      const campaigns = (await readPromoCampaigns(tx)).filter((campaign) => isSecondItemCampaign(campaign) && secondItemCampaignIds.includes(campaign.id))
      if (campaigns.length !== secondItemCampaignIds.length) {
        throw new AdminOrderUpdateError('The second-item campaign of this order no longer exists, so its discount cannot be recalculated', 'second_item_campaign_missing')
      }
      recalculate((item) => {
        const product = byId.get(item.id)!
        const oldPrice = getValidOldPrice(item.price, product.oldPrice == null ? null : variantUnitPrice(toNum(product.oldPrice), item.selectedVariants ?? [])) ?? null
        return campaigns.flatMap((campaign) => {
          const rule = isSecondItemProductEligible(campaign, { id: item.id, price: item.price, brand: product.brand, oldPrice }) ? toPromotionRule(campaign) : null
          return rule ? [rule] : []
        })
      }, false)
    }

    // Manual/campaign discounts have no promoCode; a destination-only edit must
    // retain their economic value just as it retains a promo discount.
    const discountRate = oldSubtotal > 0 ? oldDiscount / oldSubtotal : 0
    const discount = campaignDiscount ?? Math.round(subtotal * discountRate * 100) / 100
    if (!linesUnchanged && campaignDiscount === undefined && discount > 0) {
      // Scaling is exact by line only for a discount that covered the whole order. Otherwise the
      // edited order keeps no split and staff confirm the amount of a return.
      const everyLine = (lines: ServerOrderItem[]) => lines.map((_, index) => index)
      const uniform = splitDiscount(oldDiscount, currentItems, everyLine(currentItems))
        ?.every((share, index) => toCents(share) === toCents(currentItems[index].promotionDiscount ?? 0))
      const shares = uniform ? splitDiscount(discount, items, everyLine(items)) : undefined
      items = items.map((item, index) => withDiscountShare(item, shares?.[index]))
    }
    const shippingSettings = await getShippingSettings(tx)
    let destination: ReturnType<typeof validateOrderDelivery>
    try {
      destination = validateOrderDelivery({ ...input, deliveryMethod, country: input.country ?? current.country }, shippingSettings, { existingMethod: current.deliveryMethod })
    } catch (error) {
      throw new AdminOrderUpdateError(error instanceof Error ? error.message : 'Invalid destination', 'invalid_item')
    }
    const { country, deliveryLocation } = destination
    const delivery = calcDeliveryFee(deliveryMethod, subtotal - discount, country, shippingSettings)
    const bonusSpent = current.bonusSpent ?? 0
    // The edited order keeps the VAT model it was placed with (lib/tax.ts orderVat).
    const placedUnderLines = orderVat({
      subtotal: oldSubtotal, discount: oldDiscount, delivery: toNum(current.delivery), tax: toNum(current.tax),
      total: toNum(current.total), bonusSpent, paymentProvider: current.paymentProvider, paymentMethod: current.paymentMethod, items: currentItems,
    }).model === 'lines'
    const tax = placedUnderLines
      ? calculateOrderVat({ lines: items.map((item) => ({ price: item.price, quantity: item.quantity, giftDiscount: giftDiscountOf(item) })), discount, delivery, bonusSpent })
      : extractVat(subtotal - discount)
    // bonusSpent is persisted in points (100 points = EUR 1), not in euros.
    // Subtracting the raw point count made edited orders commonly collapse to EUR 0.00.
    const total = Math.max(0, Math.round((subtotal - discount + delivery - pointsToEuros(bonusSpent)) * 100) / 100)

    const updated = await tx.order.update({
      where: { id: orderId },
      data: {
        items,
        subtotal,
        discount,
        delivery,
        tax,
        total,
        deliveryMethod,
        address: destination.address,
        city: destination.city,
        pickupStoreId: destination.pickupStoreId ?? null,
        country,
        deliveryLocation: deliveryLocation ?? Prisma.DbNull,
        postalCode: destination.postalCode ?? null,
        // Every edit invalidates the old session, including equal-total item changes.
        paymentSessionId: null,
      },
    })

    await appendServerAudit(tx, request, admin, {
        action: 'order.updated', entityType: 'order', entityId: orderId,
        entityTitle: `${current.firstName} ${current.lastName}`.trim(),
        before: { items: current.items, subtotal: oldSubtotal, total: toNum(current.total), address: current.address },
        after: { items, subtotal, total, address: input.address },
    })
    return updated
  })

  return mapDbToServerOrder(row)
}
