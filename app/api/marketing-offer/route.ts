import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { getServerUser } from '@/lib/server-auth'
import {
  acceptMarketingOffer,
  claimMarketingOffer,
  declineMarketingOffer,
  type MarketingOfferKind,
} from '@/lib/marketing-offer'

export const runtime = 'nodejs'

const KINDS: readonly MarketingOfferKind[] = ['modal', 'banner']
const ACTIONS = ['show', 'accept', 'decline'] as const
type Action = typeof ACTIONS[number]

/**
 * Subscribe prompts for the signed-in customer (state: lib/marketing-offer.ts).
 * - show: claim the prompt before displaying it; `show: false` means another tab or device
 *   already showed it, or it is no longer due
 * - accept: marketing consent for the account's own address (never lifts an opt-out)
 * - decline: no more prompts (consent and opt-outs unchanged)
 * Closing a prompt needs no request: it was recorded by `show`.
 */
export async function POST(request: NextRequest): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    const body = await request.json().catch(() => null) as { action?: unknown; kind?: unknown } | null
    const action = body?.action as Action
    const kind = body?.kind as MarketingOfferKind
    if (!ACTIONS.includes(action) || !KINDS.includes(kind)) {
      return NextResponse.json({ error: 'invalid_request' }, { status: 400 })
    }
    if (action === 'show') return NextResponse.json({ show: await claimMarketingOffer(user.id, kind) })
    if (action === 'decline') {
      await declineMarketingOffer(user.id, kind)
      return NextResponse.json({ ok: true })
    }
    const result = await acceptMarketingOffer(request, user, kind)
    if (result === 'subscribed' || result === 'already_subscribed') return NextResponse.json({ ok: true, status: result })
    return NextResponse.json({ error: result }, { status: 409 })
  } catch (error) {
    logApiError('[marketing-offer]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
