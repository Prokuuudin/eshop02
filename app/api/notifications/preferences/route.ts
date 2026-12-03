import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/server-auth'
import {
  clientCanLiftSuppression,
  getMarketingConsentState,
  grantMarketingConsent,
  withdrawMarketingConsent,
} from '@/lib/newsletter-store'

export const runtime = 'nodejs'

const CHANNELS = ['app', 'email', 'both'] as const
type NotificationChannel = typeof CHANNELS[number]

function isChannel(value: unknown): value is NotificationChannel {
  return typeof value === 'string' && (CHANNELS as readonly string[]).includes(value)
}

// Internal notifications (channel / subscribed) and marketing email consent are separate
// settings: the consent never changes the notification settings and vice versa.
export async function GET(): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const settings = await prisma.user.findUnique({
      where: { id: user.id },
      select: { notificationChannel: true, notificationsSubscribed: true },
    })
    const marketing = await getMarketingConsentState(prisma, user.id)
    return NextResponse.json({
      channel: isChannel(settings?.notificationChannel) ? settings.notificationChannel : 'app',
      subscribed: settings?.notificationsSubscribed === true,
      marketingConsent: marketing?.consent === true,
      // Only whether the client can change it themselves — never who set a block or why.
      marketingBlocked: marketing?.optOut ? !clientCanLiftSuppression(marketing.optOut) : false,
    })
  } catch (error) {
    logApiError('[notifications/preferences GET]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const body = await request.json().catch(() => null) as { channel?: unknown; subscribed?: unknown; marketingConsent?: unknown } | null
    const hasChannel = body?.channel !== undefined
    const hasSubscribed = body?.subscribed !== undefined
    const hasMarketing = body?.marketingConsent !== undefined
    if ((!hasChannel && !hasSubscribed && !hasMarketing)
      || (hasChannel && !isChannel(body?.channel))
      || (hasSubscribed && typeof body?.subscribed !== 'boolean')
      || (hasMarketing && typeof body?.marketingConsent !== 'boolean')) {
      return NextResponse.json({ error: 'invalid_preferences' }, { status: 400 })
    }

    if (hasMarketing) {
      const wantsConsent = body?.marketingConsent === true
      const blocked = await prisma.$transaction(async (tx) => {
        const current = await tx.user.findUnique({ where: { id: user.id }, select: { id: true, email: true } })
        if (!current) return false
        const state = await getMarketingConsentState(tx, user.id)
        // An administrator's block (or an erasure entry) cannot be lifted by the client.
        if (wantsConsent && state?.optOut && !clientCanLiftSuppression(state.optOut)) return true
        const audit = { request, actor: user, source: 'account' as const }
        if (wantsConsent) await grantMarketingConsent(tx, current, audit)
        else await withdrawMarketingConsent(tx, current, audit)
        return false
      })
      if (blocked) return NextResponse.json({ error: 'marketing_blocked' }, { status: 409 })
    }

    const updated = hasChannel || hasSubscribed
      ? await prisma.user.update({
        where: { id: user.id },
        data: {
          ...(hasChannel ? { notificationChannel: body?.channel as NotificationChannel } : {}),
          ...(hasSubscribed ? { notificationsSubscribed: body?.subscribed as boolean } : {}),
        },
        select: { notificationChannel: true, notificationsSubscribed: true },
      })
      : await prisma.user.findUnique({ where: { id: user.id }, select: { notificationChannel: true, notificationsSubscribed: true } })
    const marketing = await getMarketingConsentState(prisma, user.id)
    return NextResponse.json({
      channel: updated?.notificationChannel ?? 'app',
      subscribed: updated?.notificationsSubscribed === true,
      marketingConsent: marketing?.consent === true,
      marketingBlocked: marketing?.optOut ? !clientCanLiftSuppression(marketing.optOut) : false,
    })
  } catch (error) {
    logApiError('[notifications/preferences PATCH]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
