import { NextRequest, NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/server-auth'
import { canManageTestAddresses, disableTestAddress } from '@/lib/mailings/test-addresses'

export const runtime = 'nodejs'

/** Disables an allowlisted test address (kept for the journal of past tests). Managers only. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const actor = await requireAdminPermission('marketing.manage')
  if (actor instanceof NextResponse) return actor
  if (!canManageTestAddresses(actor)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const { id } = await params
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const result = await disableTestAddress(id, { request, user: actor })
  return result.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: result.error }, { status: 404 })
}
