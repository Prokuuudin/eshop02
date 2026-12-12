import { NextResponse, type NextRequest } from 'next/server'
import { requireAdminPermission } from '@/lib/server-auth'
import { historyAccess, listLegacyMailHistory, listMailHistory } from '@/lib/mailings/history'

export async function GET(request: NextRequest): Promise<Response> {
  const user = await requireAdminPermission('marketing.manage')
  if (user instanceof NextResponse) return user
  const access = historyAccess(user)
  const params = request.nextUrl.searchParams
  const data = params.get('archive') === '1' ? await listLegacyMailHistory(params, access) : await listMailHistory(params, access)
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
}
