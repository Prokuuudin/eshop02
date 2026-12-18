import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { getOrderMetrics } from '@/lib/admin/dashboard-metrics'

const ALLOWED_CHART_DAYS = [7, 30, 90]

/** Order figures of /admin, /account and /admin/orders; definitions in lib/admin/dashboard-metrics.ts. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireAdminPermission('orders.read')
    if (user instanceof NextResponse) return user

    const requestedDays = parseInt(req.nextUrl.searchParams.get('days') ?? '', 10)
    const days = ALLOWED_CHART_DAYS.includes(requestedDays) ? requestedDays : 30
    return NextResponse.json(await getOrderMetrics(days))
  } catch (e) {
    logApiError("[admin/orders/stats GET]", e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
