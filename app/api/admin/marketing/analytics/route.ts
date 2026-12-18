import { NextRequest, NextResponse } from 'next/server'
import { getPromoAnalytics } from '@/lib/admin/analytics-metrics'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'

const PERIOD_DAYS = new Map<string | null, number | null>([['7d', 7], ['30d', 30], ['90d', 90], ['all', null]])

/** Promo codes in paid orders. The path keeps its old name, as the page URL does. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireAdminPermission('orders.read')
    if (user instanceof NextResponse) return user

    const days = PERIOD_DAYS.get(req.nextUrl.searchParams.get('period'))
    return NextResponse.json(await getPromoAnalytics(days === undefined ? 30 : days))
  } catch (e) {
    logApiError('[admin/marketing/analytics GET]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
