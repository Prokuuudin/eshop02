import { NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { getCustomerMetrics, getStockMetrics, type DashboardSummary } from '@/lib/admin/dashboard-metrics'

export const runtime = 'nodejs'

/** Customer and stock figures of the admin dashboard; definitions in lib/admin/dashboard-metrics.ts. */
export async function GET(): Promise<NextResponse> {
  try {
    for (const permission of ['customers.read', 'catalog.read'] as const) {
      const user = await requireAdminPermission(permission)
      if (user instanceof NextResponse) return user
    }
    const [customers, stock] = await Promise.all([getCustomerMetrics(), getStockMetrics()])
    return NextResponse.json({ customers, stock } satisfies DashboardSummary)
  } catch (error) {
    logApiError('[admin/dashboard/summary GET]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
