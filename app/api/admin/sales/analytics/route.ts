import { NextRequest, NextResponse } from 'next/server'
import { getSalesAnalytics } from '@/lib/admin/dashboard-metrics'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'

const PERIOD_DAYS = new Map<string | null, number | null>([['7d', 7], ['30d', 30], ['90d', 90], ['all', null]])

// Aggregates are computed in SQL instead of shipping the entire order table to the browser; the
// formulas are the ones of the admin dashboards.
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireAdminPermission('orders.read')
    if (user instanceof NextResponse) return user

    const days = PERIOD_DAYS.get(req.nextUrl.searchParams.get('period'))
    return NextResponse.json(await getSalesAnalytics(days === undefined ? 30 : days))
  } catch (e) {
    logApiError('[admin/sales/analytics GET]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
