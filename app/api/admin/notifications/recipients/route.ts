import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission } from '@/lib/server-auth'
import { logApiError } from '@/lib/observability'
import { parseOffsetPagination } from '@/lib/pagination'
import { newsletterSubscriberUserIds, suppressedUserIds } from '@/lib/marketing-suppression'

const DELIVERY_FILTERS = ['all', 'email', 'app', 'both', 'disabled', 'promo_email', 'promo_app'] as const

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const caller = await requireAdminPermission('marketing.manage')
    if (caller instanceof NextResponse) return caller
    const search = req.nextUrl.searchParams.get('search')?.trim() ?? ''
    const delivery = req.nextUrl.searchParams.get('delivery') ?? 'all'
    if (!(DELIVERY_FILTERS as readonly string[]).includes(delivery)) {
      return NextResponse.json({ error: 'invalid_delivery_filter' }, { status: 400 })
    }
    const { skip, take } = parseOffsetPagination(req.nextUrl.searchParams, { defaultTake: 50, maxTake: 100 })
    // promo_email: a marketing basis (account consent or a confirmed newsletter sign-up) and no
    // opt-out, regardless of notification settings. promo_app: the account's own consent, no
    // opt-out and in-app notifications switched on (a newsletter sign-up is an email basis only).
    const blockedIds = delivery === 'promo_email' || delivery === 'promo_app' ? await suppressedUserIds(prisma) : []
    const subscriberIds = delivery === 'promo_email' ? await newsletterSubscriberUserIds(prisma) : []
    const deliveryWhere =
      delivery === 'disabled' ? { notificationsSubscribed: false }
        : delivery === 'all' ? {}
          : delivery === 'promo_email' ? { AND: [{ OR: [{ marketingConsent: true }, ...(subscriberIds.length ? [{ id: { in: subscriberIds } }] : [])] }], ...(blockedIds.length ? { id: { notIn: blockedIds } } : {}) }
            : delivery === 'promo_app' ? { marketingConsent: true, notificationsSubscribed: true, notificationChannel: { in: ['app', 'both'] }, ...(blockedIds.length ? { id: { notIn: blockedIds } } : {}) }
              : { notificationsSubscribed: true, notificationChannel: delivery }
    // Imported cardholders remain dormant until they complete registration.
    // Synthetic and anonymised addresses must never appear as recipients.
    const where = {
      platformRole: 'customer',
      mustChangePassword: false,
      NOT: [
        { email: { endsWith: '@client.local', mode: 'insensitive' as const } },
        { email: { endsWith: '@deleted.invalid', mode: 'insensitive' as const } },
      ],
      ...deliveryWhere,
      ...(search ? { OR: [
      { name: { contains: search, mode: 'insensitive' as const } }, { email: { contains: search, mode: 'insensitive' as const } },
      { phone: { contains: search, mode: 'insensitive' as const } }, { cardNumber: { contains: search, mode: 'insensitive' as const } },
      ] } : {}),
    }
    const [rows, total] = await Promise.all([
      prisma.user.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take, select: { id: true, email: true, name: true, phone: true, cardNumber: true, notificationChannel: true, notificationsSubscribed: true, marketingConsent: true } }),
      prisma.user.count({ where }),
    ])
    const ids = rows.map((u) => u.id)
    const [suppressed, subscribed] = await Promise.all([
      suppressedUserIds(prisma, ids).then((list) => new Set(list)),
      newsletterSubscriberUserIds(prisma, ids).then((list) => new Set(list)),
    ])
    const users = rows.map((u) => ({ ...u, marketingSuppressed: suppressed.has(u.id), newsletterSubscribed: subscribed.has(u.id) }))
    return NextResponse.json({ users, total, skip, take })
  } catch (error) {
    logApiError('[admin/notifications/recipients]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
