import { NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { getMarketingAudienceSummary } from '@/lib/admin/marketing-audience'

export const runtime = 'nodejs'

/** Aggregate promotional email audience (counts only). Read-only. */
export async function GET(): Promise<Response> {
  const caller = await requireAdminPermission('marketing.manage')
  if (caller instanceof NextResponse) return caller
  try {
    return NextResponse.json(await getMarketingAudienceSummary())
  } catch (error) {
    logApiError('[admin/marketing-audience]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
