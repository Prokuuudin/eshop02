import { NextResponse, type NextRequest } from 'next/server'
import { requireAdminPermission } from '@/lib/server-auth'
import { reconcileLegacyDraft } from '@/lib/mailings/history-actions'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireAdminPermission('marketing.manage')
  if (user instanceof NextResponse) return user
  const { id } = await params
  const result = await reconcileLegacyDraft(id, await request.json().catch(() => null), { request, user })
  return NextResponse.json(result.body, { status: result.status })
}
