import { NextResponse, type NextRequest } from 'next/server'
import { hasAdminPermission } from '@/lib/admin-permissions'
import { requireAdminPermission } from '@/lib/server-auth'
import { prisma } from '@/lib/prisma'
import { DETAIL_RETENTION_MS, historyAccess, mailHistoryDetail, HISTORY_PAGE_SIZE } from '@/lib/mailings/history'
import { anonymizeHistory, makeDraftFromHistory, reconcileHistory } from '@/lib/mailings/history-actions'

type Context = { params: Promise<{ id: string; action: string }> }
const error = (text: string, status: number) => NextResponse.json({ error: text }, { status })

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  const { id, action } = await params
  if (action !== 'deliveries' && action !== 'asset') return error('not_found', 404)
  const user = await requireAdminPermission('marketing.manage')
  if (user instanceof NextResponse) return user
  if (!hasAdminPermission(user, 'users.manage')) return error('forbidden', 403)
  const send = await mailHistoryDetail(id, historyAccess(user))
  if (!send) return error('not_found', 404)
  if (action === 'asset') {
    const name = request.nextUrl.searchParams.get('name')
    if (!name || name.length > 255) return error('not_found', 404)
    const row = await prisma.mailSendAsset.findUnique({
      where: { sendId_assetName_purpose: { sendId: id, assetName: name, purpose: 'attachment' } },
      select: { fileName: true, asset: { select: { data: true } } },
    })
    if (!row) return error('not_found', 404)
    return new Response(new Uint8Array(row.asset.data), { headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.fileName).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16))}`,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    } })
  }
  if (send.finishedAt && send.finishedAt.valueOf() <= Date.now() - DETAIL_RETENTION_MS) {
    return NextResponse.json({ rows: [], next: null, individualDetailExpired: true })
  }
  const cursor = request.nextUrl.searchParams.get('cursor')
  const rows = await prisma.mailDelivery.findMany({
    where: { sendId: id, anonymizedAt: null, ...(cursor ? { id: { gt: cursor } } : {}) },
    select: {
      id: true, channel: true, status: true, reason: true, emailMask: true, accountId: true, finishedAt: true,
      attempts: { orderBy: { number: 'asc' }, select: { number: true, startedAt: true, finishedAt: true, outcome: true, errorCode: true } },
    },
    take: HISTORY_PAGE_SIZE + 1, orderBy: { id: 'asc' },
  })
  return NextResponse.json({
    rows: rows.slice(0, HISTORY_PAGE_SIZE), next: rows.length > HISTORY_PAGE_SIZE ? rows[HISTORY_PAGE_SIZE - 1].id : null,
  }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest, { params }: Context): Promise<Response> {
  const user = await requireAdminPermission('marketing.manage')
  if (user instanceof NextResponse) return user
  const { id, action } = await params
  const actor = { request, user }
  const result = action === 'draft' ? await makeDraftFromHistory(id, actor)
    : action === 'reconcile' ? await reconcileHistory(id, actor)
      : action === 'anonymize' ? await anonymizeHistory(id, await request.json().catch(() => null), actor)
        : null
  return result ? NextResponse.json(result.body, { status: result.status }) : error('not_found', 404)
}
