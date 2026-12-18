import type { ExtendedPrismaClient, ExtendedTransactionClient } from '@/lib/prisma'
import { toNum } from '@/lib/decimal'
import { DECIDED_STATUSES, evaluateReturn, type RefundOrder, type RefundOrderItem, type ReturnRefund, type ReturnRow } from '@/lib/return-refund'
import { toCents } from '@/lib/second-item-discount'

/** Audit record of an amount confirmed by staff; also the evidence that a preliminary amount is final. */
export const REFUND_CONFIRMED_ACTION = 'return.refund_confirmed'

export const REFUND_ORDER_SELECT = { items: true, discount: true, delivery: true, total: true, paymentStatus: true } as const

export function toRefundOrder(order: { items: unknown; discount: Parameters<typeof toNum>[0]; delivery: Parameters<typeof toNum>[0]; total: Parameters<typeof toNum>[0]; paymentStatus: string }): RefundOrder {
  return {
    items: order.items as RefundOrderItem[],
    discount: toNum(order.discount), delivery: toNum(order.delivery), total: toNum(order.total),
    paymentStatus: order.paymentStatus,
  }
}

type StoredReturn = { id: string; orderId: string; status: string; items: unknown; refundAmount: Parameters<typeof toNum>[0] }

/**
 * What may be refunded for a stored return now, given the payment of its order and the other
 * decided returns. A decision calls it under the order lock (see app/api/returns/[id]).
 */
export async function loadReturnRefund(db: ExtendedPrismaClient | ExtendedTransactionClient, ret: StoredReturn): Promise<ReturnRefund> {
  const order = await db.order.findUnique({ where: { id: ret.orderId }, select: REFUND_ORDER_SELECT })
  if (!order) {
    return { ok: true, refundAmount: 0, preliminary: false, paid: 0, refundedBefore: 0, remaining: 0, blocked: 'order_not_found', settled: false }
  }
  const decided = await db.returnRequest.findMany({
    where: { orderId: ret.orderId, id: { not: ret.id }, status: { in: DECIDED_STATUSES } }, select: { items: true, refundAmount: true },
  })
  const amount = toNum(ret.refundAmount)
  return evaluateReturn(
    toRefundOrder(order),
    ret.items as ReturnRow[],
    decided.map((other) => ({ items: other.items, refundAmount: toNum(other.refundAmount) })),
    ret.status === 'approved' ? { refundAmount: amount, confirmed: await isRefundConfirmed(db, ret.id, amount) } : undefined,
  )
}

async function isRefundConfirmed(db: ExtendedPrismaClient | ExtendedTransactionClient, returnId: string, amount: number): Promise<boolean> {
  const record = await db.auditLog.findFirst({
    where: { entityType: 'return', entityId: returnId, action: REFUND_CONFIRMED_ACTION }, orderBy: { sequence: 'desc' }, select: { after: true },
  })
  const confirmed = (record?.after as { refundAmount?: unknown } | null | undefined)?.refundAmount
  return typeof confirmed === 'number' && toCents(confirmed) === toCents(amount)
}
