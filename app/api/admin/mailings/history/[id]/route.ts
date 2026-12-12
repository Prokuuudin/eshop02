import { NextResponse, type NextRequest } from 'next/server'
import { requireAdminPermission } from '@/lib/server-auth'
import { hasAdminPermission } from '@/lib/admin-permissions'
import { historyAccess, mailHistoryDetail } from '@/lib/mailings/history'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireAdminPermission('marketing.manage')
  if (user instanceof NextResponse) return user
  const { id } = await params
  const row = await mailHistoryDetail(id, historyAccess(user))
  if (!row) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const mayReadAttachments = hasAdminPermission(user, 'users.manage')
  const snapshot = row.snapshot as { attachments?: unknown; content?: unknown; audience?: unknown; preview?: unknown } | null
  const data = mayReadAttachments ? row : {
    ...row, assets: [], snapshot: snapshot && { content: snapshot.content, audience: snapshot.audience, preview: snapshot.preview },
  }
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
}
