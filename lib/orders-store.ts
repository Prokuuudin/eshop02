import { create } from 'zustand'
import { CartItem } from './cart-store'
import type { ServerOrderItem } from './orders-data-types'

export type DeliveryMethod = import('@/lib/delivery').CheckoutDeliveryMethod
export type PaymentStatus = 'unpaid' | 'pending' | 'paid' | 'refunded' | 'failed'
export type OrderStatus = 'pending' | 'confirmed' | 'shipped' | 'delivered' | 'cancelled'

export type OrderLegalDetails =
  // Optional identity supplied by the customer for this order invoice only.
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

/** A cart line plus the campaign split the server stored with the order. */
export type OrderItem = CartItem & Pick<ServerOrderItem, 'promotionDiscount' | 'promotionDiscountedUnits' | 'promotionId' | 'promotionRules' | 'promotionTerms' | 'promotions'>

export interface Order {
  id: string
  /** Server-authoritative fulfilment status. Missing legacy rows are pending. */
  status?: OrderStatus
  createdAt: Date
  items: OrderItem[]
  subtotal: number
  tax: number
  vatModel?: import('./tax').VatModel
  delivery: number
  deliveryMethod: DeliveryMethod
  /** Магазин самовывоза (id из data/stores.ts); только при deliveryMethod='pickup'. */
  pickupStoreId?: string
  paymentMethod: string
  promoCode?: string
  discount: number
  total: number
  firstName: string
  lastName: string
  email: string
  phone: string
  /** Comment entered by the customer during checkout; distinct from the manager's OrderNote. */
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
  paymentStatus?: PaymentStatus
  paymentProvider?: 'manual' | 'paysera' | 'paypal'
  paymentSessionId?: string
  operationalExceptions?: Array<{
    code: string
    productIds: unknown
    firstSeenAt: string
    occurrences: number
  }>
  /** Admin list only: open bonus_shortfall exception — points still missing and current balance. */
  bonusShortfall?: { shortfallPoints: number; availablePoints: number } | null
  language?: string
  /** Владелец заказа на момент оформления; см. /api/orders/my (userId OR email). */
  userId?: string
  /** Current Hairshop Pro card number of the invoice payer; populated only for admin invoice rendering. */
  customerCardNumber?: string
  /** Физ./юр. лицо, выбранное на чекауте; см. app/[lang]/checkout/CheckoutFormSections.tsx. */
  legalDetails?: OrderLegalDetails
}

type OrdersStore = {
  orders: Order[]
  replaceOrders: (orders: Order[]) => void
  addOrder: (order: Order) => void
  upsertOrder: (order: Order) => void
  getOrder: (id: string) => Order | undefined
  updateOrderPayment: (id: string, updates: Partial<Pick<Order, 'paymentStatus' | 'paymentProvider' | 'paymentSessionId'>>) => void
}

export const useOrders = create<OrdersStore>()(
    (set, get) => ({
      orders: [],
      replaceOrders: (orders) => set({
        orders: orders.map((order) => ({ ...order, createdAt: new Date(order.createdAt) })),
      }),
      addOrder: (order: Order) => {
        set((state) => ({
          orders: [order, ...state.orders]
        }))
      },
      upsertOrder: (order: Order) => {
        set((state) => {
          const existingIndex = state.orders.findIndex((item) => item.id === order.id)
          if (existingIndex === -1) {
            return {
              orders: [order, ...state.orders]
            }
          }

          const nextOrders = [...state.orders]
          nextOrders[existingIndex] = {
            ...nextOrders[existingIndex],
            ...order
          }

          return {
            orders: nextOrders
          }
        })
      },
      getOrder: (id: string) => {
        return get().orders.find((order) => order.id === id)
      },
      updateOrderPayment: (id, updates) => {
        set((state) => ({
          orders: state.orders.map((order) => (order.id === id ? { ...order, ...updates } : order))
        }))
      }
    })
)
