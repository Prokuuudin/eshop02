import { NextRequest, NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { readBody } from '@/lib/mailings/saved-mail-http'
import {
  TEST_ADDRESS_LIMITS, addTestAddress, canManageTestAddresses, listAllTestAddresses, listOwnTestAddresses, listTestOperators,
} from '@/lib/mailings/test-addresses'

export const runtime = 'nodejs'

/**
 * Stage 5c allowlist of test letter addresses. `?scope=mine` (any sender of the centre) lists the
 * caller's own active addresses for the send dialog; the full list, the operators and changes are
 * for a platform admin with marketing.manage and users.manage. Cross-site writes: proxy.ts.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const actor = await requireAdminPermission('marketing.manage')
  if (actor instanceof NextResponse) return actor
  if (request.nextUrl.searchParams.get('scope') === 'mine') {
    const caps = mailingCapabilities(actor)
    if (!caps.canMarketingEmail && !caps.canNotify) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    return NextResponse.json({ addresses: await listOwnTestAddresses(actor.id), canManage: canManageTestAddresses(actor) })
  }
  if (!canManageTestAddresses(actor)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const [addresses, operators] = await Promise.all([listAllTestAddresses(), listTestOperators()])
  return NextResponse.json({ addresses, operators, limits: TEST_ADDRESS_LIMITS })
}

export async function POST(request: NextRequest): Promise<Response> {
  const actor = await requireAdminPermission('marketing.manage')
  if (actor instanceof NextResponse) return actor
  if (!canManageTestAddresses(actor)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const body = await readBody(request)
  if (!body) return NextResponse.json({ error: 'invalid_body' }, { status: 400 })
  const result = await addTestAddress({ operatorId: body.operatorId, address: body.address, label: body.label }, { request, user: actor })
  if (result.ok) return NextResponse.json({ id: result.id }, { status: 201 })
  return NextResponse.json({ error: result.error, ...(result.error === 'too_many' ? { max: TEST_ADDRESS_LIMITS.perOperator } : {}) },
    { status: result.error === 'already_allowed' ? 409 : 400 })
}
