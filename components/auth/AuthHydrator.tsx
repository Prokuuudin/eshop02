'use client'

import { useEffect } from 'react'
import type { ReactElement } from 'react'
import { CURRENT_KEY, getCurrentUser, notifyAuthChanged } from '@/lib/auth-storage'
import { readMarketingOfferKind, useMarketingOfferStore } from '@/lib/marketing-offer-store'

export default function AuthHydrator(): ReactElement | null {
  useEffect(() => {
    localStorage.removeItem('access-request-store')

    let validatedUserId: string | null = null
    let cancelled = false

    const validate = (): void => {
      // Guests have no cached identity to validate. Skipping this request removes an
      // unnecessary auth/database round trip from the common public-page path.
      const cached = getCurrentUser()
      if (!cached) {
        validatedUserId = null
        useMarketingOfferStore.getState().setOffer(null, null)
        return
      }
      // Once per page load and once after each sign-in (a different user): the same session
      // check also says whether a subscribe prompt is due. No polling.
      if (cached.id === validatedUserId) return
      validatedUserId = cached.id

      fetch('/api/auth/me')
        .then((response) => response.json())
        .then(({ user, marketingOffer }) => {
          if (cancelled) return
          if (!user) {
            validatedUserId = null
            useMarketingOfferStore.getState().setOffer(null, null)
            localStorage.removeItem(CURRENT_KEY)
            notifyAuthChanged()
            return
          }
          validatedUserId = user.id
          useMarketingOfferStore.getState().setOffer(user.id, readMarketingOfferKind(marketingOffer))
          const refreshed = { ...user, password: '' }
          if (JSON.stringify(cached) !== JSON.stringify(refreshed)) {
            localStorage.setItem(CURRENT_KEY, JSON.stringify(refreshed))
            notifyAuthChanged()
          }
        })
        .catch(() => {
          validatedUserId = null
        })
    }

    validate()
    window.addEventListener('eshop-user-changed', validate)
    return () => {
      cancelled = true
      window.removeEventListener('eshop-user-changed', validate)
    }
  }, [])

  return null
}
