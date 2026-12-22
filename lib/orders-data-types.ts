import type { ExtendedTransactionClient } from '@/lib/prisma'

export type ServerPaymentStatus = 'unpaid' | 'pending' | 'paid' | 'failed' | 'refunded'

export type ServerOrderItem = {
  id: string
  title: string
  brand: string
  image: string
  category: string
  price: number
  rating: number
  stock: number
  quantity: number
  /** Product article captured at the time the order is created/edited. */
  sku?: string
  lineKey?: string
  variantLabel?: string
  /** Variant options validated against the product's own variant groups at checkout.
   *  A type literal (not the SelectedVariant interface) so it stays assignable to Prisma Json. */
  selectedVariants?: Array<{ groupName: string; value: string; priceAdjustment?: number }>
  /** Share of Order.discount on this line (euros, line total), whatever the discount was: campaign, promo
   *  code or manual. `price` stays the undiscounted unit price and Order.discount the amount charged off.
   *  Returns rely on it only when the shares add up to Order.discount (lib/discount-split.ts); older
   *  orders have shares for second-item campaigns only. */
  promotionDiscount?: number
  promotionDiscountedUnits?: number
  promotionId?: string
  /** Conditions of the applied "buy X, get Y free" campaigns, also on paid lines that took part.
   *  An edit or a return of the order is recalculated from them, not from the current campaign. */
  promotionRules?: import('@/lib/buy-x-get-y').BuyXGetYRule[]
  /** The same for percentage and second-item campaigns. Stored only when the order has a gift or several
   *  campaigns; one such campaign alone is fully described by the fields above. */
  promotionTerms?: import('@/lib/promotion-allocation').PromotionTerm[]
  /** Split of `promotionDiscount` by campaign, when the order has campaigns of several kinds or the line has
   *  more than one. `units` are the discounted ones. promotionId is then not set, unless all are gifts. */
  promotions?: Array<{ campaignId: string; units: number; discount: number }>
}

export type ServerOrderLegalDetails =
  // Invoice-specific identity; never copied into the customer profile.
  | { customerType: 'individual'; invoicePersonalCode?: string }
  | {
      customerType: 'company'
      companyName: string
      regNumber: string
      vatNumber?: string
      legalAddress: string
      bankName: string
      iban: string
    }

export type ServerOrder = {
  id: string
  createdAt: string
  items: ServerOrderItem[]
  legalDetails?: ServerOrderLegalDetails
  subtotal: number
  tax: number
  vatModel?: import('./tax').VatModel
  delivery: number
  deliveryMethod: string
  /** Server-validated pickup store; its destination is persisted in address/city. */
  pickupStoreId?: string
  paymentMethod: string
  promoCode?: string
  discount: number
  total: number
  firstName: string
  lastName: string
  email: string
  phone: string
  /** Customer-supplied checkout comment. Never use this for internal admin notes. */
  customerComment?: string
  address: string
  city: string
  country?: import('./delivery').DeliveryCountry
  trackingNumber?: string
  trackingUrl?: string
  labelUrl?: string
  shipmentCarrier?: string
  deliveryLocation?: import('@/lib/delivery-locations').DeliveryLocation
  deliveryLocationId?: string
  postalCode?: string
  bonusSpent?: number
  bonusEarned?: number
  paymentStatus?: ServerPaymentStatus
  paymentProvider?: 'manual' | 'paysera' | 'paypal'
  paymentSessionId?: string
  stockReservationStatus?: 'reserved' | 'committed' | 'released'
  stockReservedUntil?: string
  stockReleasedAt?: string
  language?: string
  userId?: string
  companyId?: string
  /** Server-scoped digest used to make checkout creation idempotent. */
  checkoutKey?: string
}

/** Thrown when one or more order items exceed the product's current stock. */
export class InsufficientStockError extends Error {
  readonly items: string[]

  constructor(items: string[]) {
    super(`Insufficient stock for: ${items.join(', ')}`)
    this.name = 'InsufficientStockError'
    this.items = items
  }
}

export class InsufficientBonusPointsError extends Error {
  constructor() {
    super('Insufficient bonus points')
    this.name = 'InsufficientBonusPointsError'
  }
}

export class PromoCodeUsageLimitError extends Error {
  constructor() {
    super('Promo code usage limit reached')
    this.name = 'PromoCodeUsageLimitError'
  }
}

export class ExistingCheckoutOrderError extends Error {
  constructor(readonly order: ServerOrder) {
    super('Checkout request was already completed')
    this.name = 'ExistingCheckoutOrderError'
  }
}

export class AdminOrderUpdateError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'paid_order' | 'released_stock' | 'invalid_item' | 'invalid_variant' | 'insufficient_stock' | 'awaiting_grins_sync' | 'second_item_campaign_missing' | 'imported_order_amounts' | 'bonus_spend_exceeds_total'
  ) {
    super(message)
    this.name = 'AdminOrderUpdateError'
  }
}

export type AdminOrderUpdateInput = {
  pickupStoreId?: string
  items: Array<{ id: string; quantity: number; lineKey?: string; variantLabel?: string; selectedVariants?: Array<{ groupName: string; value: string }> }>
  address: string
  city: string
  country?: import('./delivery').DeliveryCountry
  deliveryLocation?: import('@/lib/delivery-locations').DeliveryLocation
  deliveryLocationId?: string
  postalCode?: string
  /** Absent only for an imported order: its method is a free text of the old shop. */
  deliveryMethod?: import('@/lib/delivery').CheckoutDeliveryMethod
}

export type PrepareOrder = (
  tx: ExtendedTransactionClient,
  currentBonusBalance: number | null
) => Promise<Omit<ServerOrder, 'id'>>
