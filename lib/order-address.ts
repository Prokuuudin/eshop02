import { stores } from '@/data/stores'
import type { Order } from '@/lib/orders-store'

/** A legacy pickup may have only the store's postal code in its address snapshot. */
export function getOrderPickupStore(order: { pickupStoreId?: string | null; address: string }): (typeof stores)[number] | undefined {
  if (order.pickupStoreId) return stores.find((candidate) => candidate.id === order.pickupStoreId)
  const postalCode = order.address.match(/LV-\d{4}/)?.[0]
  return postalCode === undefined ? undefined : stores.find((candidate) => candidate.address.lv.includes(postalCode))
}

function normalizeLatvianPlaceName(value: string): string {
  return value.replace(/Riga/gi, 'Rīga').replace(/Рига/gi, 'Rīga')
}

/** Known company/store addresses are always rendered from their Latvian source.
 * Customer-entered street names are preserved, with known Riga spellings fixed. */
export function formatOrderAddressLatvian(
  order: Pick<Order, 'deliveryMethod' | 'pickupStoreId' | 'address' | 'city' | 'postalCode' | 'deliveryLocation'>
): string {
  if (order.deliveryLocation) {
    const location = order.deliveryLocation
    return [location.name, location.address, location.city, location.postalCode].filter(Boolean).join(', ')
  }
  if (order.deliveryMethod === 'pickup') {
    const store = getOrderPickupStore(order)

    if (store) return store.address.lv
  }

  return [order.address, order.city, order.postalCode]
    .filter(Boolean)
    .map((part) => normalizeLatvianPlaceName(String(part)))
    .join(', ')
}
