'use client'

import React, { useEffect, useId, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAuthStore } from '@/lib/auth-store'
import { getCookieConsent, COOKIE_CONSENT_CHANGED_EVENT } from '@/lib/cookie-consent'
import { useUnprefixedPathname } from '@/lib/i18n-context'
import { useMarketingOfferStore, type MarketingOfferKind } from '@/lib/marketing-offer-store'
import { useTranslation } from '@/lib/use-translation'

/** Never over checkout, payment, sign-in or admin flows. */
const EXCLUDED_ROUTES = ['/admin', '/auth', '/checkout', '/payment', '/order', '/invitation-opt-out']
/** The account page has its own consent switch (and the B2B chat in the bottom corner). */
const BANNER_EXCLUDED_ROUTES = [...EXCLUDED_ROUTES, '/account']
/** One prompt per visit (tab session), whatever the server says on later page loads. */
const VISIT_KEY = 'hairshoppro.marketing-offer.prompted'
const SHOW_DELAY_MS = 1500

const onRoute = (pathname: string, routes: string[]) => routes.some((route) => pathname === route || pathname.startsWith(`${route}/`))

function promptedThisVisit(): boolean {
  try {
    return window.sessionStorage.getItem(VISIT_KEY) === '1'
  } catch {
    return false
  }
}

function markPromptedThisVisit(): void {
  try {
    window.sessionStorage.setItem(VISIT_KEY, '1')
  } catch {
    // Storage can be unavailable; the server-side state still limits the prompts.
  }
}

async function postOffer(action: 'show' | 'accept' | 'decline', kind: MarketingOfferKind): Promise<Response> {
  return fetch('/api/marketing-offer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, kind }),
  })
}

type Phase = 'idle' | 'open' | 'saving' | 'done'
type Message = { tone: 'success' | 'error' | 'info'; text: string } | null

/**
 * Subscribe prompts for signed-in customers without marketing consent (lib/marketing-offer.ts):
 * the modal once, then the banner on later visits at most every 7 days. The server decides
 * which one is due (via /api/auth/me) and records the display before it happens, so another
 * tab or device does not show it again. Closing (X, Escape) is not a decision.
 */
export default function MarketingOfferPrompt(): React.ReactElement | null {
  const { t } = useTranslation()
  const titleId = useId()
  const pathname = useUnprefixedPathname()
  const user = useAuthStore((s) => s.user)
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  const offerUserId = useMarketingOfferStore((s) => s.userId)
  const kind = useMarketingOfferStore((s) => s.kind)
  const setOffer = useMarketingOfferStore((s) => s.setOffer)
  const [cookieDecided, setCookieDecided] = useState(false)
  const [shown, setShown] = useState<MarketingOfferKind | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [message, setMessage] = useState<Message>(null)
  const [shownFor, setShownFor] = useState<string | null>(null)
  const bannerRef = useRef<HTMLElement>(null)
  const asked = useRef(false)

  // Wait for the cookie banner to be answered: two bottom overlays at once are too much.
  useEffect(() => {
    const update = () => setCookieDecided(getCookieConsent() !== null)
    update()
    window.addEventListener(COOKIE_CONSENT_CHANGED_EVENT, update)
    return () => window.removeEventListener(COOKIE_CONSENT_CHANGED_EVENT, update)
  }, [])

  const due = kind !== null
    && isAuthenticated
    && user !== null
    && user.id === offerUserId
    && !user.isNewUser
    && cookieDecided
    && !onRoute(pathname, kind === 'banner' ? BANNER_EXCLUDED_ROUTES : EXCLUDED_ROUTES)

  useEffect(() => {
    if (!due || !kind || shown || asked.current || promptedThisVisit()) return
    const timer = window.setTimeout(() => {
      asked.current = true
      // Once asked, the answer is used even if the page changed meanwhile: the server has already
      // recorded the display. On an excluded page it simply waits (see the render guard).
      postOffer('show', kind)
        .then((res) => (res.ok ? res.json() : { show: false }))
        .then((data: { show?: boolean }) => {
          markPromptedThisVisit()
          // Shown or not, this page load is done with it: no second attempt, no other prompt.
          setOffer(offerUserId, null)
          if (data.show === true) {
            setShown(kind)
            setShownFor(offerUserId)
            setPhase('open')
          }
        })
        .catch(() => {})
    }, SHOW_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [due, kind, shown, offerUserId, setOffer])

  const close = React.useCallback(() => {
    setPhase('idle')
    setShown(null)
  }, [])

  // Escape closes the banner while focus is inside it (the modal handles Escape itself).
  useEffect(() => {
    if (shown !== 'banner') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && bannerRef.current?.contains(document.activeElement)) close()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [shown, close])

  // Signed out (or another account) while a prompt is open: show nothing.
  if (!shown || phase === 'idle' || !isAuthenticated || user?.id !== shownFor) return null
  // Claimed but now on checkout (or another excluded page): show once the client leaves it.
  if (onRoute(pathname, shown === 'banner' ? BANNER_EXCLUDED_ROUTES : EXCLUDED_ROUTES)) return null

  const accept = async () => {
    setPhase('saving')
    setMessage(null)
    try {
      const res = await postOffer('accept', shown)
      const data = await res.json().catch(() => ({})) as { error?: string }
      if (res.ok) {
        setPhase('done')
        setMessage({ tone: 'success', text: t('marketingOffer.success') })
        if (shown === 'banner') window.setTimeout(close, 4000)
        return
      }
      setPhase(data.error === 'blocked' || data.error === 'unavailable' ? 'done' : 'open')
      setMessage(data.error === 'blocked' || data.error === 'unavailable'
        ? { tone: 'info', text: t('marketingOffer.blocked') }
        : { tone: 'error', text: t('marketingOffer.error') })
    } catch {
      setPhase('open')
      setMessage({ tone: 'error', text: t('marketingOffer.error') })
    }
  }

  const decline = () => {
    // The prompt goes away at once; the choice is saved in the background.
    void postOffer('decline', shown).catch(() => {})
    close()
  }

  const messageView = message && (
    <p
      role={message.tone === 'error' ? 'alert' : 'status'}
      className={`marketing-offer__message text-sm ${message.tone === 'success' ? 'text-green-700 dark:text-green-400' : message.tone === 'error' ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}`}
    >
      {message.text}
    </p>
  )

  const email = user?.email ?? ''

  if (shown === 'modal') {
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close() }}>
        <DialogContent className="marketing-offer marketing-offer--modal max-w-lg gap-5 px-6 py-6">
          <DialogHeader className="space-y-2 pr-6 text-left">
            <DialogTitle className="text-xl font-bold leading-tight">{t('marketingOffer.modalTitle')}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">{t('marketingOffer.modalText')}</DialogDescription>
          </DialogHeader>
          {phase === 'done' ? (
            <div className="space-y-4">
              {messageView}
              <DialogFooter>
                <Button type="button" className="w-full sm:w-auto" onClick={close}>{t('marketingOffer.close')}</Button>
              </DialogFooter>
            </div>
          ) : (
            <>
              {email && <p className="marketing-offer__address text-xs text-muted-foreground">{t('marketingOffer.address', undefined, { email })}</p>}
              {messageView}
              <div className="marketing-offer__actions flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
                <Button type="button" size="lg" className="w-full sm:w-auto" disabled={phase === 'saving'} onClick={() => void accept()}>
                  {t('marketingOffer.accept')}
                </Button>
                <Button type="button" size="lg" variant="outline" className="w-full sm:w-auto" disabled={phase === 'saving'} onClick={decline}>
                  {t('marketingOffer.decline')}
                </Button>
              </div>
              <p className="marketing-offer__hint text-xs text-muted-foreground">{t('marketingOffer.unsubscribeHint')}</p>
            </>
          )}
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <section
      ref={bannerRef}
      aria-labelledby={titleId}
      className="marketing-offer marketing-offer--banner fixed inset-x-3 bottom-3 z-[90] rounded-xl border border-border bg-card p-4 pr-11 text-card-foreground shadow-lg animate-in fade-in-0 slide-in-from-bottom-2 duration-300 sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-[380px]"
    >
      <button
        type="button"
        onClick={close}
        aria-label={t('marketingOffer.close')}
        className="absolute right-1 top-1 inline-flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
      <h2 id={titleId} className="marketing-offer__title text-base font-semibold leading-snug">{t('marketingOffer.bannerTitle')}</h2>
      {phase === 'done' ? (
        <div className="mt-2">{messageView}</div>
      ) : (
        <>
          <p className="marketing-offer__text mt-1 text-sm text-muted-foreground">{t('marketingOffer.bannerText')}</p>
          {messageView && <div className="mt-2">{messageView}</div>}
          <div className="marketing-offer__actions mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="button" size="sm" disabled={phase === 'saving'} onClick={() => void accept()}>
              {t('marketingOffer.bannerAccept')}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" disabled={phase === 'saving'} onClick={decline}>
              {t('marketingOffer.never')}
            </Button>
          </div>
          <p className="marketing-offer__hint mt-2 text-xs text-muted-foreground">{t('marketingOffer.bannerHint')}</p>
        </>
      )}
    </section>
  )
}
