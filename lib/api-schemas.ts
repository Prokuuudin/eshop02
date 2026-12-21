import { acceptedDeliveryMethodIds } from './delivery'
import { hasLegacyPaymentMethod } from './order-origin'
import { z } from 'zod'

export const adminOrderCreateSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().max(100).optional().default(''),
  phone: z.string().trim().max(32).optional().default(''),
  items: z.array(z.object({
    id: z.string().trim().min(1).max(200),
    quantity: z.number().int().min(1).max(10_000),
    // Admin-entered manual orders may override the catalog price (e.g. a
    // negotiated discount) - unlike public checkout, which always recomputes
    // price from the DB.
    unitPrice: z.number().finite().min(0).max(1_000_000),
  })).min(1).max(200),
  deliveryMethod: z.enum(acceptedDeliveryMethodIds),
  address: z.string().trim().max(500).optional().default(''),
  city: z.string().trim().max(200).optional().default(''),
  pickupStoreId: z.string().trim().max(100).optional(),
  deliveryLocationId: z.string().trim().max(100).optional(),
  country: z.enum(['LV', 'LT', 'EE']).optional(),
  postalCode: z.string().trim().max(50).optional(),
  paymentMethod: z.string().trim().min(1).max(100)
    .refine((paymentMethod) => !hasLegacyPaymentMethod({ paymentMethod }), 'Historical payment methods are reserved for imported orders'),
  paymentStatus: z.enum(['unpaid', 'paid']).optional().default('unpaid'),
  promoCode: z.string().trim().max(64).optional(),
  discount: z.number().finite().min(0).max(1_000_000).optional().default(0),
  /** Free units shown to staff; a different amount at saving time is reported instead of applied. */
  expectedGiftDiscount: z.number().finite().min(0).max(1_000_000).optional(),
  notes: z.string().trim().max(2_000).optional(),
}).strict()

/** Free units of a staff order before it is saved. */
export const adminOrderGiftPreviewSchema = adminOrderCreateSchema.pick({ items: true })

export const adminOrderUpdateSchema = z.object({
  orderId: z.string().trim().min(1).max(100),
  items: z.array(z.object({
    id: z.string().trim().min(1).max(200),
    quantity: z.number().int().min(1).max(10_000),
    lineKey: z.string().trim().max(300).optional(),
    variantLabel: z.string().trim().max(300).optional(),
    // Option names for a line added by staff; anything else (price, adjustment) is dropped.
    selectedVariants: z.array(z.object({
      groupName: z.string().max(200),
      value: z.string().max(200),
    })).max(20).optional(),
  })).min(1).max(500),
  address: z.string().trim().max(500),
  city: z.string().trim().max(200),
  pickupStoreId: z.string().trim().max(100).optional(),
  deliveryLocationId: z.string().trim().max(100).optional(),
  country: z.enum(['LV', 'LT', 'EE']).optional(),
  postalCode: z.string().trim().max(50).optional(),
  // Required by the store for every order of this shop; an imported order has none of these.
  deliveryMethod: z.enum(acceptedDeliveryMethodIds).optional(),
}).strict()

export const paymentMethodSchema = z.enum(['bank', 'cash'])
export const deliveryMethodSchema = z.enum(acceptedDeliveryMethodIds)

export const returnRequestSchema = z.object({
  orderId: z.string().trim().min(1).max(100),
  reason: z.enum(['defective', 'wrong_item', 'changed_mind', 'not_as_described', 'damaged', 'other']),
  comment: z.string().trim().max(2_000).optional(),
  firstName: z.string().trim().max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(50).optional(),
  items: z.array(z.object({
    productId: z.string().trim().min(1).max(200),
    /** Order line of the product; tells its variants apart. */
    lineKey: z.string().min(1).max(10_000).optional(),
    quantity: z.number().int().min(1).max(10_000),
  }).strict()).min(1).max(500),
  /** Only calculate the refund, create nothing. */
  preview: z.literal(true).optional(),
}).strict()
