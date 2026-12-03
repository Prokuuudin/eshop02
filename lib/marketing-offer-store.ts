import { create } from 'zustand'

export type MarketingOfferKind = 'modal' | 'banner'

/**
 * Which subscribe prompt is due for the signed-in customer, as /api/auth/me reported it
 * (components/auth/AuthHydrator). Client mirror only: the server decides and re-checks.
 */
type MarketingOfferState = {
  userId: string | null
  kind: MarketingOfferKind | null
  setOffer: (userId: string | null, kind: MarketingOfferKind | null) => void
}

export const useMarketingOfferStore = create<MarketingOfferState>((set) => ({
  userId: null,
  kind: null,
  setOffer: (userId, kind) => set({ userId, kind }),
}))

export function readMarketingOfferKind(value: unknown): MarketingOfferKind | null {
  return value === 'modal' || value === 'banner' ? value : null
}
