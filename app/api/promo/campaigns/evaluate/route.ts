import { NextRequest, NextResponse } from 'next/server'
import { isPriceableCart, PricingComplexityError } from '@/lib/cart-limits'
import { checkRateLimit } from '@/lib/rate-limit'
import { prisma } from '@/lib/prisma'
import { evaluatePromoCampaigns } from '@/lib/promo-campaigns'
import { getServerUser } from '@/lib/server-auth'
import { resolveLineItems, type LineItemInput } from '@/lib/server-pricing'

export const runtime = 'nodejs'

export async function POST(request: NextRequest): Promise<Response> {
  // eligibleAmount/discount are derived from B2B catalog prices, which guests must not
  // learn — not even indirectly. Authorize before any pricing work.
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  try {
    const body = await request.json() as { items?: LineItemInput[] }
    const requested = Array.isArray(body.items) ? body.items : []
    if (!isPriceableCart(requested)) return NextResponse.json({ error: 'invalid_items' }, { status: 400 })
    const limit = await checkRateLimit(`campaign-evaluate:${user.id}`, { windowMs: 60_000, maxAttempts: 60 })
    if (limit.limited) return NextResponse.json({ error: 'rate_limited' }, {
      status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))) },
    })
    const items = await resolveLineItems(requested, prisma)
    return NextResponse.json(await evaluatePromoCampaigns(items, prisma))
  } catch (error) {
    if (error instanceof PricingComplexityError) return NextResponse.json({ error: error.message }, { status: 422 })
    return NextResponse.json({ error: 'failed_to_evaluate' }, { status: 400 })
  }
}
