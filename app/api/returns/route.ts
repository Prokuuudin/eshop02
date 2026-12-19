import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/server-auth'
import { parseOffsetPagination } from '@/lib/pagination'
import { returnRequestSchema } from '@/lib/api-schemas'
import { toNum } from '@/lib/decimal'
import { REFUND_ORDER_SELECT, toRefundOrder } from '@/lib/return-decision'
import { DECIDED_STATUSES, evaluateReturn, preliminaryRefundReason, type ReturnRow } from '@/lib/return-refund'

export const runtime = 'nodejs'

class ReturnValidationError extends Error {
  constructor(readonly error: string, readonly status: number, readonly productId?: string) {
    super(error)
  }
}

async function withSerializableRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if ((error as { code?: string })?.code !== 'P2034' || attempt >= 2) throw error
    }
  }
}

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    const { skip, take } = parseOffsetPagination(req.nextUrl.searchParams)
    // Admins may scope the list to a single customer (e.g. the customer profile
    // page's Returns tab) via ?email=. Non-admins only ever see returns of orders
    // they own, regardless of this param. Omitting it keeps the existing unfiltered
    // behavior for callers like the /admin/returns page.
    const emailFilter = req.nextUrl.searchParams.get('email')?.trim().toLowerCase() || undefined
    const ownedOrders = user.platformRole === 'admin'
      ? []
      : await prisma.order.findMany({ where: { userId: user.id }, select: { id: true } })
    const where = user.platformRole === 'admin'
      ? (emailFilter ? { email: { equals: emailFilter, mode: 'insensitive' as const } } : {})
      : { orderId: { in: ownedOrders.map((order) => order.id) } }
    const [returns, total] = await Promise.all([
      prisma.returnRequest.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
      prisma.returnRequest.count({ where }),
    ])
    const orderIds = [...new Set(returns.map((item) => item.orderId))]
    const orders = orderIds.length > 0
      ? await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, ...REFUND_ORDER_SELECT } })
      : []
    const preliminaryOrders = new Set(user.platformRole === 'admin' ? orders.filter((order) => preliminaryRefundReason(toRefundOrder(order))).map((order) => order.id) : [])
    const orderItemsById = new Map(orders.map((order) => [
      order.id, Array.isArray(order.items) ? order.items as Array<Record<string, unknown>> : [],
    ]))
    return NextResponse.json({
      returns: returns.map((item) => ({
        ...item,
        ...(preliminaryOrders.has(item.orderId) ? { refundPreliminary: true } : {}),
        items: (Array.isArray(item.items) ? item.items as Array<Record<string, unknown>> : []).map((returnItem) => {
          const orderLines = orderItemsById.get(item.orderId)?.filter((line) => line.id === returnItem.productId) ?? []
          const orderItem = orderLines.find((line) => line.lineKey === returnItem.lineKey) ?? orderLines[0]
          return {
            ...returnItem,
            ...(orderItem && typeof orderItem.title === 'string' ? { title: orderItem.title } : {}),
            ...(orderItem && typeof orderItem.price === 'number' ? { price: orderItem.price } : {}),
            ...(orderItem && typeof orderItem.image === 'string' ? { image: orderItem.image } : {}),
          }
        }),
        createdAt: item.createdAt.toISOString(),
        resolvedAt: item.resolvedAt?.toISOString() ?? null,
      })),
      total,
    })
  } catch (error) {
    logApiError("[returns GET]", error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const parsed = returnRequestSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ error: 'invalid_return_request', issues: parsed.error.issues }, { status: 400 })
    const body = parsed.data

    // Combining duplicate rows closes the `same product twice in one request` bypass.
    const requested = new Map<string, ReturnRow>()
    for (const { productId, lineKey, quantity } of body.items) {
      const key = JSON.stringify([productId, lineKey ?? ''])
      requested.set(key, { productId, ...(lineKey ? { lineKey } : {}), quantity: (requested.get(key)?.quantity ?? 0) + quantity })
    }
    const items = [...requested.values()]

    const result = await withSerializableRetry(() => prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id: body.orderId! } })
      if (!order) throw new ReturnValidationError('order_not_found', 404)
      if (user.platformRole !== 'admin' && order.userId !== user.id) {
        throw new ReturnValidationError('forbidden', 403)
      }

      const priorReturns = await tx.returnRequest.findMany({
        where: { orderId: body.orderId, status: { not: 'rejected' } },
        select: { items: true, refundAmount: true, status: true },
      })
      // The decision on the request calculates the amount again, see app/api/returns/[id].
      const evaluated = evaluateReturn(toRefundOrder(order), items, priorReturns.map((prior) => ({
        items: prior.items, refundAmount: toNum(prior.refundAmount), open: !DECIDED_STATUSES.includes(prior.status),
      })))
      if (!evaluated.ok) throw new ReturnValidationError(evaluated.error, 400, evaluated.productId)
      const { refundAmount, preliminary, preliminaryReason, blocked } = evaluated
      if (body.preview) return { refundAmount, preliminary, ...(preliminaryReason ? { preliminaryReason } : {}), ...(blocked ? { blocked } : {}) }

      const created = await tx.returnRequest.create({
        data: {
          id: randomUUID(), orderId: body.orderId!, reason: body.reason!, items, refundAmount,
          comment: typeof body.comment === 'string' ? body.comment : null,
          firstName: user.platformRole === 'admin' ? order.firstName : (user.name ?? order.firstName),
          lastName: order.lastName,
          email: order.email,
          phone: order.phone,
          status: 'pending',
        },
      })
      return { returnId: created.id, refundAmount }
    }, { isolationLevel: 'Serializable' }))

    if (!('returnId' in result)) return NextResponse.json(result)
    return NextResponse.json(result, { status: 201 })
  } catch (error) {
    if (error instanceof ReturnValidationError) {
      return NextResponse.json(
        { error: error.error, ...(error.productId ? { productId: error.productId } : {}) },
        { status: error.status },
      )
    }
    logApiError("[returns POST]", error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}


