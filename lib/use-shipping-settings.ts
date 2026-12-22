'use client'
import { useEffect, useState } from 'react'
import { DEFAULT_COMMERCE_SETTINGS, type CommerceSettings } from './commerce-settings'
import { NEW_ORDER_VAT_MODEL, type NewOrderVatModel } from './tax'
export function useShippingSettings(): CommerceSettings & { shippingReady: boolean; shippingError: boolean; payseraCheckoutEnabled: boolean; newOrderVatModel: NewOrderVatModel } {
  const [settings, setSettings] = useState<CommerceSettings>(DEFAULT_COMMERCE_SETTINGS)
  const [shippingReady, setShippingReady] = useState(false)
  const [shippingError, setShippingError] = useState(false)
  // Hidden until the server says otherwise; a failed fetch keeps Paysera hidden.
  const [payseraCheckoutEnabled, setPayseraCheckoutEnabled] = useState(false)
  const [newOrderVatModel, setNewOrderVatModel] = useState<NewOrderVatModel>(NEW_ORDER_VAT_MODEL)
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/shipping', { signal: controller.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('shipping_settings_unavailable')
      const payload = await response.json()
      // The server mode is authoritative if this tab was loaded from a different release.
      // The stage-3 release before this contract always writes lines.
      setNewOrderVatModel(payload.newOrderVatModel === 'goods' ? 'goods' : 'lines')
      setSettings({ ...DEFAULT_COMMERCE_SETTINGS, delivery: payload.delivery })
      setPayseraCheckoutEnabled(payload.payments?.paysera === true)
      setShippingReady(true)
    }).catch(() => { if (!controller.signal.aborted) setShippingError(true) })
    return () => controller.abort()
  }, [])
  return { ...settings, shippingReady, shippingError, payseraCheckoutEnabled, newOrderVatModel }
}
