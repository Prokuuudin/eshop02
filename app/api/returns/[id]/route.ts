import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/server-auth'
import { appendServerAudit } from '@/lib/server-audit'
import { releaseOrderStock, StockLedgerError } from '@/lib/stock-ledger'
import { z } from 'zod'
import { toNum } from '@/lib/decimal'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import type { ReturnRequest } from '@/generated/prisma/client'
import { loadReturnRefund, REFUND_CONFIRMED_ACTION } from '@/lib/return-decision'
import { DECIDED_STATUSES, RETURN_TRANSITIONS } from '@/lib/return-refund'
import { toCents } from '@/lib/second-item-discount'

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
  constructor(readonly error: string, readonly details: object = {}, readonly status = 409) {
    super(error)
  }
}

const decisionSchema = z.object({
  /** Amount staff saw and confirmed. Required while the calculated one is only preliminary. */
  confirmedRefundAmount: z.number().finite().min(0).max(1_000_000).optional(),
  /** Take the goods back although no money may be refunded. */
  withoutRefund: z.literal(true).optional(),
  reason: z.string().trim().max(1000).optional(),
})
type Decision = z.infer<typeof decisionSchema>

const MIN_REASON_LENGTH = 10

type DecidedRefund = { amount: number; confirmation?: { before: object; after: object } }

/**
 * Fixes the amount of a return under the order lock. The amount of a request is an estimate that
 * assumed every other open request would be accepted; here only the payment and the returns
 * accepted so far count, so concurrent decisions never add up to more than was paid.
 */
async function decideRefund(tx: ExtendedTransactionClient, ret: ReturnRequest, status: string, decision: Decision): Promise<DecidedRefund> {
  const refund = await loadReturnRefund(tx, ret)
  if (!refund.ok) throw new ReturnDecisionError(refund.error, { productId: refund.productId })
  const { refundAmount: calculated, preliminary, paid, refundedBefore, remaining, blocked, settled } = refund
  const stored = toNum(ret.refundAmount)
  const { confirmedRefundAmount: confirmed, withoutRefund } = decision
  const reason = decision.reason ?? ''

  const result = ((): DecidedRefund => {
    const confirm = (amount: number): DecidedRefund => ({
      amount,
      confirmation: {
        before: { refundAmount: stored, calculatedAmount: calculated, preliminary, paid, refundedBefore, remaining },
        after: { refundAmount: amount, status, ...(blocked ? { withoutRefund: true, blocked } : {}) },
      },
    })
    if (blocked) {
      if (!withoutRefund || status === 'refunded') throw new ReturnDecisionError('refund_blocked', { refund })
      return confirm(0)
    }
    if (settled && stored > 0 && (confirmed === undefined || toCents(confirmed) === toCents(stored))) return { amount: stored }
    if (!preliminary) {
      // An amount promised earlier that no longer fits is replaced only with staff knowing it.
      const replaces = ret.status === 'approved' && stored > 0
      if (confirmed === undefined ? replaces : toCents(confirmed) !== toCents(calculated)) throw new ReturnDecisionError('refund_amount_changed', { refund })
      return replaces ? confirm(calculated) : { amount: calculated }
    }
    if (confirmed === undefined) throw new ReturnDecisionError('refund_confirmation_required', { refund })
    const amount = toCents(confirmed) / 100
    if (Math.abs(confirmed - amount) > 1e-9) throw new ReturnDecisionError('invalid_refund_amount', {}, 400)
    if (toCents(amount) > toCents(remaining)) throw new ReturnDecisionError('refund_exceeds_remaining', { refund })
    if (toCents(amount) !== toCents(calculated) && reason.length < MIN_REASON_LENGTH) throw new ReturnDecisionError('refund_reason_required', {}, 400)
    return confirm(amount)
  })()
  // "Refunded" tells the customer that money is on its way.
  if (status === 'refunded' && result.amount <= 0) throw new ReturnDecisionError('nothing_to_refund', { refund })
  return result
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
      // Staff only: what a decision would refund now and why it may need a confirmation.
      ...(user.platformRole === 'admin' ? { refund: await loadReturnRefund(prisma, ret) } : {}),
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

    const requestedStatus = data.status
    if (requestedStatus !== undefined && (typeof requestedStatus !== 'string' || !(requestedStatus in RETURN_TRANSITIONS))) {
      return NextResponse.json({ error: 'invalid_status' }, { status: 400 })
    }
    const decision = decisionSchema.safeParse(body)
    if (!decision.success) return NextResponse.json({ error: 'invalid_decision', issues: decision.error.issues }, { status: 400 })

    const updated = await prisma.$transaction(async (tx) => {
      if (requestedStatus === undefined) {
        const after = await tx.returnRequest.update({ where: { id }, data })
        await appendServerAudit(tx, req, user, {
          action: user.platformRole === 'admin' ? 'return.admin_updated' : 'return.comment_updated',
          entityType: 'return', entityId: id, entityTitle: ret.orderId, before: ret, after,
        })
        return after
      }
      // The order first, as everywhere else: payments, full refunds and other decisions wait here.
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${ret.orderId} FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM "ReturnRequest" WHERE id = ${id} FOR UPDATE`
      const current = await tx.returnRequest.findUniqueOrThrow({ where: { id } })
      // Staff may settle the amount of an accepted return before any money moves.
      const same = current.status === requestedStatus
      const settling = same && requestedStatus === 'approved' && decision.data.confirmedRefundAmount !== undefined
        ? await decideRefund(tx, current, requestedStatus, decision.data) : undefined
      if (same && !settling?.confirmation) {
        // Already there, e.g. the same decision sent twice: only a new note is saved.
        const notes = Object.fromEntries((['resolution', 'comment'] as const)
          .flatMap((key) => data[key] !== undefined && data[key] !== current[key] ? [[key, data[key]]] : []))
        if (Object.keys(notes).length === 0) return current
        const after = await tx.returnRequest.update({ where: { id }, data: notes })
        await appendServerAudit(tx, req, user, {
          action: 'return.admin_updated', entityType: 'return', entityId: id, entityTitle: ret.orderId, before: current, after,
        })
        return after
      }
      if (!same && !RETURN_TRANSITIONS[current.status]?.includes(requestedStatus)) throw new ReturnDecisionError('return_closed', { status: current.status })

      const reason = decision.data.reason || null
      const refund = settling ?? (DECIDED_STATUSES.includes(requestedStatus) && current.status !== 'refunded'
        ? await decideRefund(tx, current, requestedStatus, decision.data) : undefined)
      const after = await tx.returnRequest.update({ where: { id }, data: { ...data, ...(refund ? { refundAmount: refund.amount } : {}) } })

      // Goods and money are separate: an accepted return is back in stock even without a refund,
      // and paying for it later does not add the goods again.
      if (['approved', 'refunded'].includes(requestedStatus) && current.status !== 'approved') {
        type ReturnItem = { productId: string; quantity: number }
        const items = (current.items as ReturnItem[]).map((item) => ({ id: item.productId, quantity: item.quantity }))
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
      }
      if (refund?.confirmation) {
        await appendServerAudit(tx, req, user, {
          action: REFUND_CONFIRMED_ACTION, entityType: 'return', entityId: id, entityTitle: ret.orderId, ...refund.confirmation, reason,
        })
      }
      await appendServerAudit(tx, req, user, {
        action: 'return.admin_updated', entityType: 'return', entityId: id, entityTitle: ret.orderId, before: current, after, reason,
      })
      return after
    })

    return NextResponse.json({
      return: { ...updated, createdAt: updated.createdAt.toISOString(), resolvedAt: updated.resolvedAt?.toISOString() ?? null },
    })
  } catch (e) {
    if (e instanceof ReturnDecisionError) {
      return NextResponse.json({ error: e.error, ...e.details }, { status: e.status })
    }
    if (e instanceof ReturnStockRestoreError) {
      return NextResponse.json({ error: 'return_stock_restore_failed', productId: e.productId }, { status: 409 })
    }
    logApiError("[returns/:id PATCH]", e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

