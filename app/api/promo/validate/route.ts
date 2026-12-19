import { NextRequest, NextResponse } from 'next/server'
import { isPriceableCart } from '@/lib/cart-limits'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/server-auth'
import { evaluatePromoCode, resolveLineItems, type LineItemInput } from '@/lib/server-pricing'

export const runtime = 'nodejs'

export async function POST(req: NextRequest): Promise<Response> {
  try {
    // discount/eligibleAmount are derived from B2B catalog prices: with a known code a guest
    // could compute an exact price. Authorize before any pricing work.
    const user = await getServerUser()
    if (!user) return NextResponse.json({ valid: false, error: 'unauthorized' }, { status: 401 })

    const { code, items, email } = (await req.json()) as { code?: string; items?: LineItemInput[]; email?: string }
    if (!code?.trim()) return NextResponse.json({ valid: false, error: 'code_required' })
    if (!Array.isArray(items) || items.length === 0) return NextResponse.json({ valid: false, error: 'items_required' })
    if (!isPriceableCart(items)) return NextResponse.json({ valid: false, error: 'invalid_items' }, { status: 400 })
    const resolved = await resolveLineItems(items, prisma)
    const result = await evaluatePromoCode(code, resolved, { userId: user.id, email: user.email ?? email }, prisma)
    return NextResponse.json({ ...result, error: result.reason })
  } catch {
    return NextResponse.json({ valid: false, error: 'server_error' }, { status: 500 })
  }
}
