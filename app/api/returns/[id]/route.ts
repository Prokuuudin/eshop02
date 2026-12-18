import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/server-auth'
import { appendServerAudit } from '@/lib/server-audit'
import { releaseOrderStock, StockLedgerError } from '@/lib/stock-ledger'
import { toNum } from '@/lib/decimal'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import { evaluateReturn, type RefundOrderItem, type ReturnRow } from '@/lib/return-refund'

export const runtime = 'nodejs'

const ALLOWED_USER_FIELDS = new Set(['comment'])
const ALLOWED_ADMIN_FIELDS = new Set(['status', 'resolution', 'resolvedAt', 'comment'])

/** A return belongs to whoever owns its order; the e-mail stored on it is only a contact. */
async function ownsReturnOrder(orderId: string, userId: string): Promise<boolean> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { userId: true } })
  return order?.userId === userId
}

class ReturnStockRestoreError extends Error {
  constructor(readonly productId: string) {
    super(`Unable to restore stock for ${productId}`)
  }
}

class ReturnDecisionError extends Error {
  constructor(readonly error: string, readonly productId: string) {
    super(error)
  }
}

const DECIDED_STATUSES = ['approved', 'refunded', 'completed']

/**
 * The amount of a request is an estimate that assumed every other open request would be accepted.
 * The decision fixes it from the returns accepted so far, under the order lock: whatever is
 * rejected or reopened meanwhile, the accepted returns never add up to more than was paid.
 * Null when the order no longer exists.
 */
async function decideRefundAmount(tx: ExtendedTransactionClient, ret: { id: string; orderId: string; items: unknown }): Promise<number | null> {
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${ret.orderId} FOR UPDATE`
  const order = await tx.order.findUnique({ where: { id: ret.orderId }, select: { items: true, discount: true, delivery: true, total: true } })
  if (!order) return null
  const decided = await tx.returnRequest.findMany({
    where: { orderId: ret.orderId, id: { not: ret.id }, status: { in: DECIDED_STATUSES } }, select: { items: true, refundAmount: true },
  })
  const evaluated = evaluateReturn(
    { items: order.items as RefundOrderItem[], discount: toNum(order.discount), delivery: toNum(order.delivery), total: toNum(order.total) },
    ret.items as ReturnRow[],
    decided.map((other) => ({ items: other.items, refundAmount: toNum(other.refundAmount) })),
  )
  if (!evaluated.ok) throw new ReturnDecisionError(evaluated.error, evaluated.productId)
  return evaluated.refundAmount
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { id } = await params
    const ret = await prisma.returnRequest.findUnique({ where: { id } })
    if (!ret) return NextResponse.json({ error: 'not_found' }, { status: 404 })

    if (user.platformRole !== 'admin' && !(await ownsReturnOrder(ret.orderId, user.id))) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    return NextResponse.json({
      return: { ...ret, createdAt: ret.createdAt.toISOString(), resolvedAt: ret.resolvedAt?.toISOString() ?? null },
    })
  } catch (e) {
    logApiError("[returns/:id GET]", e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const { id } = await params
    const ret = await prisma.returnRequest.findUnique({ where: { id } })
    if (!ret) return NextResponse.json({ error: 'not_found' }, { status: 404 })

    if (user.platformRole !== 'admin' && !(await ownsReturnOrder(ret.orderId, user.id))) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    const body = await req.json()
    const allowed = user.platformRole === 'admin' ? ALLOWED_ADMIN_FIELDS : ALLOWED_USER_FIELDS
    const data: Record<string, unknown> = {}

    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (allowed.has(key)) {
        if (key === 'resolvedAt') {
          data[key] = value ? new Date(value as string) : null
        } else {
          data[key] = value
        }
      }
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: 'no_allowed_fields' }, { status: 400 })
    }

    const STOCK_RESTORE_STATUSES = new Set(['approved', 'refunded'])
    const requestedStatus = typeof data.status === 'string' ? data.status : null

    const updated = await prisma.$transaction(async (tx) => {
      let after
      let changed = true
      if (requestedStatus && DECIDED_STATUSES.includes(requestedStatus) && !DECIDED_STATUSES.includes(ret.status)) {
        const refundAmount = await decideRefundAmount(tx, ret)
        if (refundAmount !== null) data.refundAmount = refundAmount
      }
      if (requestedStatus && STOCK_RESTORE_STATUSES.has(requestedStatus)) {
        const transitioned = await tx.returnRequest.updateMany({
          where: { id, status: { notIn: [...STOCK_RESTORE_STATUSES] } },
          data,
        })
        if (transitioned.count !== 1) {
          changed = false
          after = await tx.returnRequest.findUniqueOrThrow({ where: { id } })
        } else {
          type ReturnItem = { productId: string; quantity: number }
          const returnItems = ret.items as ReturnItem[]
          const items = returnItems.map((item) => ({ id: item.productId, quantity: item.quantity }))
          try {
            await releaseOrderStock(tx, {
              orderId: ret.orderId,
              items,
              reason: 'returned',
              includeDeletedLocal: true,
              requireLocalProduct: true,
            })
          } catch (error) {
            if (error instanceof StockLedgerError && error.code === 'local_product_not_found') {
              throw new ReturnStockRestoreError(error.productIds[0] ?? 'unknown')
            }
            throw error
          }
          after = await tx.returnRequest.findUniqueOrThrow({ where: { id } })
        }
      } else {
        after = await tx.returnRequest.update({ where: { id }, data })
      }
      if (changed) {
        await appendServerAudit(tx, req, user, {
          action: user.platformRole === 'admin' ? 'return.admin_updated' : 'return.comment_updated',
          entityType: 'return', entityId: id, entityTitle: ret.orderId, before: ret, after,
          reason: typeof body.reason === 'string' ? body.reason.slice(0, 1000) : null,
        })
      }
      return after
    })

    return NextResponse.json({
      return: { ...updated, createdAt: updated.createdAt.toISOString(), resolvedAt: updated.resolvedAt?.toISOString() ?? null },
    })
  } catch (e) {
    if (e instanceof ReturnDecisionError) {
      return NextResponse.json({ error: e.error, productId: e.productId }, { status: 409 })
    }
    if (e instanceof ReturnStockRestoreError) {
      return NextResponse.json({ error: 'return_stock_restore_failed', productId: e.productId }, { status: 409 })
    }
    logApiError("[returns/:id PATCH]", e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

