import { NEW_ORDER_VAT_MODEL } from '@/lib/tax'
import { isPriceableCart, PricingComplexityError } from '@/lib/cart-limits'
import { CheckoutMaintenanceError } from '@/lib/grins-import-maintenance'
import { isAccountOwnerMissing } from '@/lib/account-owner-lock'
import { validateOrderDelivery, OrderDeliveryError } from '@/lib/validate-order-delivery'
import { getShippingSettings } from '@/lib/shipping-settings-server'
import { NextRequest } from 'next/server'
import { createHash } from 'node:crypto'
import { getCorrelationId, logApiError } from '@/lib/observability'
import { authenticateRequest, successResponse, errorResponse, parsePagination } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { InvalidVariantSelectionError, ProductUnavailableError, recomputeOrderPricing } from '@/lib/server-pricing'
import { createServerOrder, ExistingCheckoutOrderError, InsufficientStockError, PromoCodeUsageLimitError, type ServerOrder } from '@/lib/orders-data-store'
import { CheckoutKeyReusedError, isSamePurchase } from '@/lib/checkout-idempotency'
import { parseOrderCustomerComment } from '@/lib/order-customer-comment'
import { hasLegacyPaymentMethod } from '@/lib/order-origin'
import { withCampaignSplit } from '@/lib/orders-data-mapping'
import { buildLineKey } from '@/lib/cart-store'
import { buildVariantKey, isSelectedVariantsInput, resolveSelectedVariants } from '@/lib/product-variants'
import { scheduleImmediateAdminOrderNotification } from '@/lib/order-admin-notification-dispatch'

export const runtime = 'nodejs'

/**
 * GET /api/v1/orders
 * Paginated list of the calling company's orders (read from the DB, scoped by companyId).
 *
 * Query: page, limit, paymentStatus, sortBy (date|total), sortOrder (asc|desc)
 */
export async function GET(req: NextRequest): Promise<Response> {
  try {
    const auth = await authenticateRequest(req)
    if (!auth.authenticated) {
      return errorResponse(auth.error || 'Unauthorized', auth.status || 401)
    }

    // Orders are tenant-scoped by companyId. Without a company scope we must not return
    // every order in the system, so require it.
    const companyId = auth.user.companyId
    if (!companyId) {
      return errorResponse('Company scope required (x-company-id)', 400)
    }

    const { page, limit, offset } = parsePagination(req)
    const { searchParams } = new URL(req.url)

    const where: Record<string, unknown> = { companyId }
    const paymentStatus = searchParams.get('paymentStatus')
    if (paymentStatus) where.paymentStatus = paymentStatus

    const dir: 'asc' | 'desc' = searchParams.get('sortOrder') === 'asc' ? 'asc' : 'desc'
    const orderBy =
      searchParams.get('sortBy') === 'total' ? { total: dir } : { createdAt: dir }

    const [rows, total] = await Promise.all([
      prisma.order.findMany({ where, orderBy, skip: offset, take: limit }),
      prisma.order.count({ where }),
    ])

    return successResponse({
      orders: rows.map((o) => ({
        id: o.id,
        email: o.email,
        createdAt: o.createdAt instanceof Date ? o.createdAt.toISOString() : String(o.createdAt),
        items: o.items,
        subtotal: o.subtotal,
        total: o.total,
        paymentStatus: o.paymentStatus,
        paymentMethod: o.paymentMethod,
        address: {
          firstName: o.firstName,
          lastName: o.lastName,
          address: o.address,
          city: o.city,
          postalCode: o.postalCode,
          phone: o.phone,
        },
      })),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    })
  } catch (error) {
    logApiError("[v1/orders GET]", error)
    return errorResponse('Internal server error', 500)
  }
}

/**
 * POST /api/v1/orders
 * Create an order (API key required). Prices are recomputed server-side from the catalog;
 * client-supplied prices are ignored.
 *
 * Body: { items: [{ productId, quantity, selectedVariants?: [{ groupName, value }] }], address: {...}, payment?, promoCode?, deliveryMethod?, notes? }
 */
export async function POST(req: NextRequest): Promise<Response> {
  const correlationId = getCorrelationId(req)
  try {
    const auth = await authenticateRequest(req)
    if (!auth.authenticated) {
      return errorResponse(auth.error || 'Unauthorized', auth.status || 401)
    }
    if (!auth.user.apiAccess) {
      return errorResponse('API access required', 403)
    }
    if (!auth.user.companyId) {
      return errorResponse('Company scope required', 400)
    }

    const idempotencyKey = req.headers.get('idempotency-key')?.trim() ?? ''
    if (idempotencyKey && (idempotencyKey.length < 8 || idempotencyKey.length > 200)) {
      return errorResponse('Invalid idempotency key', 400)
    }

    const body = await req.json()
    const { items, address, payment, notes, customerComment } = body as {
      items?: Array<{ productId?: string; quantity?: number; selectedVariants?: unknown }>
      address?: Record<string, string>
      payment?: string
      notes?: string
      customerComment?: string
    }

    if (!Array.isArray(items) || items.length === 0 || !isPriceableCart(items, 'partner')) {
      return errorResponse('Invalid items', 400)
    }
    if (!address) {
      return errorResponse('Address is required', 400)
    }
    if (typeof payment === 'string' && hasLegacyPaymentMethod({ paymentMethod: payment })) {
      return errorResponse('invalid_payment_method', 400)
    }
    // `notes` is the legacy public API name for the buyer's comment. It is not
    // the internal manager note stored in OrderNote.
    const parsedCustomerComment = parseOrderCustomerComment(customerComment ?? notes)
    if (!parsedCustomerComment.ok) return errorResponse(parsedCustomerComment.error, 400)

    const requestedItems = items.filter((i) => typeof i.productId === 'string' && i.productId.length > 0)
    if (requestedItems.some((i) => !isSelectedVariantsInput(i.selectedVariants))) return errorResponse('Invalid items', 400)
    const normalizedItems = requestedItems
      .map((i) => ({ id: i.productId as string, quantity: Math.max(1, Math.floor(Number(i.quantity) || 1)) }))

    if (normalizedItems.length === 0) {
      return errorResponse('No valid items', 400)
    }

    const destination = validateOrderDelivery({
      ...address, country: body.country === undefined ? address.country : body.country, deliveryMethod: body.deliveryMethod,
      pickupStoreId: body.pickupStoreId, deliveryLocationId: body.deliveryLocationId,
    }, await getShippingSettings())
    if (payment === 'cash' && (destination.deliveryMethod !== 'pickup' || destination.pickupStoreId !== 'riga-office')) return errorResponse('cash_payment_unavailable', 400)
    if (payment === 'paypal') return errorResponse('payment_method_unavailable', 400)
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const customerEmail = email || 'api-user@example.com'
    const promoCode = typeof body.promoCode === 'string' ? body.promoCode.trim() : ''
    // Codes with personal limits need a buyer e-mail and a key that belongs to the company: the
    // x-company-id header of an unbound key is as easy to change as the e-mail. Without them the
    // pricing has nobody to count the limit for and does not apply such a code.
    const promoCompanyId = promoCode && email && auth.user.companyBound ? auth.user.companyId : undefined
    // Build full order line items from the catalog (title/brand/etc.) for display.
    const products = await prisma.product.findMany({
      where: { id: { in: normalizedItems.map((i) => i.id) } },
      select: { id: true, title: true, brand: true, image: true, category: true, rating: true, stock: true, technicalSpecs: true },
    })
    const productById = new Map(products.map((p) => [p.id, p]))

    // An unknown product is rejected by the pricing step below; here only its variants matter.
    const variants = normalizedItems.map((line, index) => {
      const product = productById.get(line.id)
      return product ? resolveSelectedVariants(product.technicalSpecs, requestedItems[index].selectedVariants) : []
    })
    const invalidVariant = normalizedItems.find((_, index) => variants[index] === null)
    if (invalidVariant) return errorResponse(`Invalid variant selection: ${invalidVariant.id}`, 400)

    const orderItems = normalizedItems.map((line, index) => {
      const p = productById.get(line.id)
      const selectedVariants = variants[index] ?? []
      return {
        id: line.id,
        title: p?.title ?? line.id,
        brand: p?.brand ?? '',
        image: p?.image ?? '',
        category: p?.category ?? '',
        price: 0,
        rating: p?.rating ?? 0,
        stock: p?.stock ?? 0,
        quantity: line.quantity,
        ...(selectedVariants.length > 0 ? {
          lineKey: buildLineKey(line.id, selectedVariants),
          variantLabel: selectedVariants.map((variant) => `${variant.groupName}: ${variant.value}`).join(', '),
          selectedVariants,
        } : {}),
      }
    })

    const order: Omit<ServerOrder, 'id'> = {
      createdAt: new Date().toISOString(),
      items: orderItems,
      subtotal: 0,
      tax: 0,
      vatModel: NEW_ORDER_VAT_MODEL,
      delivery: 0,
      paymentMethod: payment || 'transfer',
      discount: 0,
      total: 0,
      firstName: address.firstName || 'API',
      lastName: address.lastName || 'User',
      email: customerEmail,
      phone: address.phone || '',
      customerComment: parsedCustomerComment.value,
      ...destination,
      paymentStatus: 'unpaid',
      paymentProvider: payment === 'paysera' ? 'paysera' : 'manual',
      stockReservationStatus: payment === 'paysera' ? 'reserved' : 'committed',
      stockReservedUntil: payment === 'paysera' ? new Date(Date.now() + 35 * 60 * 1000).toISOString() : undefined,
      // The order belongs to the company: a key has no account, so there is no userId and no bonus.
      companyId: auth.user.companyId,
      language: 'ru',
      checkoutKey: idempotencyKey
        ? createHash('sha256').update(`${auth.user.companyId}:${idempotencyKey}`).digest('hex')
        : undefined,
    }

    const created = await createServerOrder(order, async (tx) => {
      const pricing = await recomputeOrderPricing({
        items: normalizedItems.map((line, index) => {
          const variantKey = buildVariantKey(variants[index])
          return { ...line, ...(variantKey ? { variantKey } : {}) }
        }),
        promoCode: promoCode || undefined,
        deliveryMethod: order.deliveryMethod,
        country: destination.country,
        userBonusBalance: null,
        promoCompanyId,
      }, tx)
      return {
        ...order,
        items: order.items.map((item, index) => withCampaignSplit({
          ...item,
          price: pricing.items[index]?.price ?? 0,
          quantity: pricing.items[index]?.quantity ?? item.quantity,
        }, index, pricing)),
        subtotal: pricing.subtotal,
        tax: pricing.tax,
        delivery: pricing.delivery,
        discount: pricing.discount,
        promoCode: pricing.promoApplied ? promoCode.toUpperCase() : undefined,
        total: pricing.total,
      }
    }, {
      notificationSource: 'api_v1',
      notificationCorrelationId: correlationId,
      promoCompanyId,
      // The key belongs to the company, so a colleague may repeat the request.
      isSameCheckout: (existing) => existing.companyId === auth.user.companyId && isSamePurchase(existing, order),
    })
    scheduleImmediateAdminOrderNotification(created.id, correlationId)

    return successResponse(
      {
        orderId: created.id,
        status: created.paymentStatus,
        total: created.total,
        order: created,
        createdAt: created.createdAt,
        notes: created.customerComment,
        message: 'Order created successfully',
      },
      201
    )
  } catch (error) {
    if (error instanceof PricingComplexityError) return errorResponse(error.message, 422)
    if (error instanceof CheckoutMaintenanceError) return errorResponse('checkout_maintenance', 503)
    if (isAccountOwnerMissing(error)) return errorResponse('account_changed', 409)
    if (error instanceof OrderDeliveryError) return errorResponse(error.message, 400)
    if (error instanceof CheckoutKeyReusedError) return errorResponse('idempotency_key_reused', 409)
    if (error instanceof ExistingCheckoutOrderError) {
      if (error.order.stockReservationStatus === 'released' || (error.order.stockReservationStatus === 'reserved'
        && (!error.order.stockReservedUntil || new Date(error.order.stockReservedUntil) <= new Date()))) {
        return errorResponse('stock_reservation_expired', 409)
      }
      return successResponse({
        orderId: error.order.id, status: error.order.paymentStatus,
        order: error.order, total: error.order.total, createdAt: error.order.createdAt,
        message: 'Order already created', idempotent: true,
      }, 200)
    }
    if (error instanceof ProductUnavailableError) {
      return errorResponse(`Products not available for sale: ${error.items.join(', ')}`, 409)
    }
    if (error instanceof InvalidVariantSelectionError) return errorResponse(error.message, 400)
    if (error instanceof PromoCodeUsageLimitError) return errorResponse('promo_code_usage_limit', 409)
    if (error instanceof InsufficientStockError) {
      return errorResponse(`Insufficient stock for: ${error.items.join(', ')}`, 409)
    }
    logApiError("[v1/orders POST]", error)
    return errorResponse('Internal server error', 500)
  }
}
