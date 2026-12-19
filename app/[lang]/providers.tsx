'use client'

import React, { Suspense, useEffect, useRef } from 'react'
import { I18nProvider } from '@/lib/i18n-context'
import type { Language } from '@/data/translations'
import { ToastProvider, useToast } from '@/lib/toast-context'
import { useTranslation } from '@/lib/use-translation'
import { useWishlist } from '@/lib/wishlist-store'
import { cartLimitTranslationParams, useCart } from '@/lib/cart-store'
import { seedTestAccounts } from '@/lib/auth'
import { useAuthStore } from '@/lib/auth-store'
import { useAdminStore } from '@/lib/admin-store'
import { setLocaleFormatConfig } from '@/lib/utils'
import FlyToCart from '@/components/FlyToCart'
import CookieConsent from '@/components/CookieConsent'
import GoogleAnalytics from '@/components/GoogleAnalytics'
import TelemetryReporter from '@/components/TelemetryReporter'
import type { BonusProgramConfig } from '@/lib/bonus-program'
import type { LocaleConfig } from '@/lib/locale-config'
import { useNotificationsStore } from '@/lib/notifications-store'
import { recoverFromChunkLoadError } from '@/lib/chunk-error-recovery'

function SeedAccounts(): null {
  useEffect(() => { seedTestAccounts() }, [])
  return null
}

// The single owner of the `eshop-user-changed` subscription. Hydrates the auth store once on
// mount and refreshes it on every auth change. Every other component reads useAuthStore instead
// of attaching its own listener.
function AuthStoreProvider(): null {
  useEffect(() => {
    const refresh = (): void => useAuthStore.getState().refresh()
    refresh()
    window.addEventListener('eshop-user-changed', refresh as EventListener)
    return () => window.removeEventListener('eshop-user-changed', refresh as EventListener)
  }, [])
  return null
}

// Bonus program config (rate/caps) is admin-configured but read by every guest and
// customer page (checkout, product, account) — hydrate the real value once app-wide
// instead of trusting whatever default is cached in this browser's localStorage.
function BonusConfigSync({ config }: { config: BonusProgramConfig }): null {
  useEffect(() => {
    useAdminStore.getState().setBonusProgram(config)
  }, [config])
  return null
}

// Date/price format + default-language settings are admin-configured (KV-backed) —
// hydrate the real value once app-wide so formatDate/formatEuro (lib/utils.ts)
// reflect it everywhere without threading a config prop through every call site.
function LocaleConfigSync({ config }: { config: LocaleConfig }): null {
  useEffect(() => {
    setLocaleFormatConfig(config)
  }, [config])
  return null
}

function WishlistScopeSync(): null {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const isHydrated = useAuthStore((s) => s.isHydrated)

  useEffect(() => {
    if (!isHydrated) return
    useWishlist.getState().syncWishlistScope()
  }, [userId, isHydrated])

  return null
}

function NotificationScopeSync(): null {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const isHydrated = useAuthStore((s) => s.isHydrated)

  useEffect(() => {
    if (!isHydrated) return
    useNotificationsStore.getState().syncNotificationScope(userId)
  }, [userId, isHydrated])

  return null
}

// Корзина хранится за каждым пользователем отдельно: выход или истёкшая сессия только скрывают
// её (гость корзины не видит), повторный вход восстанавливает с актуальными ценами.
// Позиции, которые больше не продаются, при восстановлении удаляются — клиенту об этом сообщаем.
function CartUserSync(): null {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const isHydrated = useAuthStore((s) => s.isHydrated)
  const { showToast } = useToast()
  const { t } = useTranslation()
  const notifyRemovedRef = useRef(() => {})
  const limitWarning = useCart((s) => s.limitWarning)
  const shownLimitWarning = useRef(0)

  useEffect(() => {
    if (limitWarning === shownLimitWarning.current) return
    shownLimitWarning.current = limitWarning
    showToast(t('cart.limitExceeded', undefined, cartLimitTranslationParams), 'error')
  }, [limitWarning, showToast, t])

  useEffect(() => {
    notifyRemovedRef.current = () => showToast(t('cart.notForSaleRemoved'), 'info')
  }, [showToast, t])

  useEffect(() => {
    if (!isHydrated) return
    void useCart.getState().syncCartUser(userId).then((removed) => {
      if (removed > 0) notifyRemovedRef.current()
    })
  }, [userId, isHydrated])

  return null
}

function ChunkErrorRecovery(): null {
  useEffect(() => {
    const handlePotentialChunkError = (error: unknown): void => {
      recoverFromChunkLoadError(error)
    }

    const onError = (event: ErrorEvent): void => {
      handlePotentialChunkError(event.error ?? event.message)
    }

    const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
      handlePotentialChunkError(event.reason)
    }

    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onUnhandledRejection)

    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onUnhandledRejection)
    }
  }, [])

  return null
}

export function Providers({
  children,
  initialLanguage,
  bonusConfig,
  localeConfig,
}: {
  children: React.ReactNode
  initialLanguage?: Language
  bonusConfig: BonusProgramConfig
  localeConfig: LocaleConfig
}): React.ReactNode {
  return (
    <I18nProvider initialLanguage={initialLanguage}>
      <ToastProvider>
        <SeedAccounts />
        <AuthStoreProvider />
        <BonusConfigSync config={bonusConfig} />
        <LocaleConfigSync config={localeConfig} />
        <WishlistScopeSync />
        <NotificationScopeSync />
        <CartUserSync />
        <TelemetryReporter />
        <ChunkErrorRecovery />
        <FlyToCart />
        <CookieConsent />
        <Suspense fallback={null}>
          <GoogleAnalytics />
        </Suspense>
        {children}
      </ToastProvider>
    </I18nProvider>
  )
}
