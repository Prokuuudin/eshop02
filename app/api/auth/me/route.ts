import { NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { getServerUser } from '@/lib/server-auth'
import { getMarketingOfferKind, type MarketingOfferKind } from '@/lib/marketing-offer'

export async function GET(): Promise<NextResponse> {
  try {
    const user = await getServerUser({ allowPasswordChangeRequired: true })
    // The subscribe prompt state rides on this existing session check (no extra request or
    // polling). It never decides access: a failure only means no prompt.
    let marketingOffer: MarketingOfferKind | null = null
    if (user) {
      try {
        marketingOffer = await getMarketingOfferKind(user)
      } catch (error) {
        logApiError('[auth/me] marketing offer', error)
      }
    }
    return NextResponse.json({ user, marketingOffer })
  } catch (e) {
    logApiError("[auth/me]", e)
    return NextResponse.json({ user: null })
  }
}
