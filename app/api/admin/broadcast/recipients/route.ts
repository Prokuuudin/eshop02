import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdmin } from '@/lib/server-auth'
import { BROADCAST_LISTS, getBroadcastAudienceCount, getBroadcastRecipients, type BroadcastList } from '@/lib/admin/broadcast-audience'

export const runtime = 'nodejs'

/** The most addresses listed for picking by hand; a longer list is reported as cut, never silently. */
const LIST_LIMIT = 2000
/** The broadcast limit (api/admin/broadcast): more picked addresses are refused there. */
const MAX_RECIPIENTS = 500

/**
 * Eligible recipients of a broadcast list, for picking addresses by hand in the admin
 * (Customers → Segments → Broadcast). Read-only. The same query the send selects with
 * (lib/admin/broadcast-audience.ts), so only addresses with a marketing basis, no opt-out and a
 * deliverable address are listed; the send re-checks every picked address anyway.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const actor = await requireAdmin()
  if (actor instanceof NextResponse) return actor
  const list = request.nextUrl.searchParams.get('list') ?? 'marketing_all'
  if (!(BROADCAST_LISTS as readonly string[]).includes(list)) {
    return NextResponse.json({ error: 'invalid_list' }, { status: 400 })
  }
  try {
    const audience = { list: list as BroadcastList }
    const [rows, count] = await Promise.all([
      getBroadcastRecipients(audience, LIST_LIMIT + 1),
      getBroadcastAudienceCount(audience),
    ])
    return NextResponse.json(
      {
        list,
        recipients: rows.slice(0, LIST_LIMIT),
        eligible: count.eligible,
        truncated: rows.length > LIST_LIMIT,
        max: MAX_RECIPIENTS,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    logApiError('[admin/broadcast/recipients]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
