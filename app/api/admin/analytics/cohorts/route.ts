import { NextRequest, NextResponse } from 'next/server'
import { getCohorts } from '@/lib/admin/analytics-metrics'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'

const REPORT_MONTHS = [6, 12, 24, 36]

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireAdminPermission('orders.read')
    if (user instanceof NextResponse) return user

    const months = Number(req.nextUrl.searchParams.get('months'))
    return NextResponse.json(await getCohorts(REPORT_MONTHS.includes(months) ? months : 12))
  } catch (e) {
    logApiError('[admin/analytics/cohorts GET]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
