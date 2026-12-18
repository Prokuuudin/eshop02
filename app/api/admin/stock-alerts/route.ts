import { NextRequest, NextResponse } from 'next/server'
import { getStockList, getStockMetrics, LOW_STOCK_MAX, type StockGroup } from '@/lib/admin/dashboard-metrics'
import { logApiError } from '@/lib/observability'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission } from '@/lib/server-auth'

export const runtime = 'nodejs'

const GROUPS: readonly string[] = ['out', 'low', 'unlinked', 'all'] satisfies StockGroup[]

export async function GET(request: NextRequest): Promise<Response> {
  const gate = await requireAdminPermission('catalog.read')
  if (gate instanceof NextResponse) return gate

  try {
    const params = request.nextUrl.searchParams
    const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, Number.parseInt(params.get('limit') ?? '50', 10) || 50))
    const threshold = Math.max(0, Number.parseInt(params.get('threshold') ?? String(LOW_STOCK_MAX), 10) || 0)
    const filter = params.get('filter') ?? ''
    const group = GROUPS.includes(filter) ? filter as StockGroup : 'low'

    const [list, counts] = await Promise.all([
      getStockList({
        group, threshold, limit,
        search: params.get('q')?.trim() ?? '',
        // The other groups hold either linked or unlinked products already.
        linkedOnly: group === 'all' && params.get('hideUnconfirmed') === 'true',
        offset: (page - 1) * limit,
      }),
      getStockMetrics(prisma, threshold),
    ])

    return NextResponse.json({
      products: list.products,
      total: list.total,
      productCount: list.productCount,
      outCount: counts.outOfStock,
      lowCount: counts.lowStock,
      unlinkedLowCount: counts.unconfirmedLow,
      unconfirmedCount: list.unlinkedCount,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(list.total / limit)),
    })
  } catch (error) {
    logApiError('[admin/stock-alerts GET]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
