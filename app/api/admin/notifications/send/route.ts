import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { appendServerAudit } from '@/lib/server-audit'
import { prisma } from '@/lib/prisma'
import { newsletterSubscriberUserIds, sendMarketingEmail, suppressedUserIds } from '@/lib/marketing-suppression'
import { marketingUnsubAvailable, marketingUnsubUrl } from '@/lib/newsletter-store'
import { getSiteUrl } from '@/lib/site-url'
import { NOTIFICATION_TYPES, countPlans, isNotificationChannelChoice, narrowPlan, planRecipient, type NotificationChannelChoice, type NotificationType } from '@/lib/notification-eligibility'
import { renderNotificationEmail } from '@/lib/mailings/render-email'

export const runtime = 'nodejs'
const MAX_RECIPIENTS = 500
const TITLE_MAX = 150
const MESSAGE_MAX = 5000
const EMAIL_CONCURRENCY = 5
type AllowedType = NotificationType

function isSafeInternalPath(value: string): boolean {
  return /^\/(?!\/)/u.test(value) && !/[\u0000-\u001f\u007f]/u.test(value)
}
type AssetInput = { path: string; name: string }
function assetName(value: string): string | null {
  const match = /^\/api\/media\/([^/?#]+)$/u.exec(value)
  try { return match ? decodeURIComponent(match[1]) : null } catch { return null }
}
export async function POST(req: NextRequest): Promise<Response> {
  try {
    const caller = await requireAdminPermission('marketing.manage')
    if (!caller || caller instanceof NextResponse || caller.platformRole !== 'admin') return caller instanceof NextResponse ? caller : NextResponse.json({ error: 'forbidden' }, { status: 403 })
    const body = await req.json().catch(() => null) as { userIds?: unknown; title?: unknown; message?: unknown; type?: unknown; link?: unknown; attachments?: unknown; dryRun?: unknown; channel?: unknown } | null
    const userIds = [...new Set(Array.isArray(body?.userIds) ? body.userIds.filter((id): id is string => typeof id === 'string' && id.length > 0) : [])]
    const type: AllowedType = NOTIFICATION_TYPES.includes(body?.type as AllowedType) ? body?.type as AllowedType : 'info'
    const dryRun = body?.dryRun === true
    // The admin's channel choice only narrows each client's plan (absent = both, as before).
    if (body?.channel !== undefined && !isNotificationChannelChoice(body.channel)) return NextResponse.json({ error: 'invalid_channel' }, { status: 400 })
    const channel: NotificationChannelChoice = isNotificationChannelChoice(body?.channel) ? body.channel : 'both'
    if (!userIds.length) return NextResponse.json({ error: 'no_recipients' }, { status: 400 })
    if (userIds.length > MAX_RECIPIENTS) return NextResponse.json({ error: 'too_many_recipients', max: MAX_RECIPIENTS }, { status: 400 })

    // Planned from the database on every call (preview and send alike): the page's badges
    // are only a hint, this is what decides who receives what.
    const users = await prisma.user.findMany({
      where: {
        id: { in: userIds },
        platformRole: 'customer',
        mustChangePassword: false,
        NOT: [
          { email: { endsWith: '@client.local', mode: 'insensitive' } },
          { email: { endsWith: '@deleted.invalid', mode: 'insensitive' } },
        ],
      },
      select: { id: true, email: true, notificationChannel: true, notificationsSubscribed: true, marketingConsent: true },
    })
    const userIdsFound = users.map((u) => u.id)
    const [suppressedIds, subscribedIds] = await Promise.all([
      suppressedUserIds(prisma, userIdsFound).then((list) => new Set(list)),
      newsletterSubscriberUserIds(prisma, userIdsFound).then((list) => new Set(list)),
    ])
    const basePlans = users.map((u) => ({ u, plan: planRecipient(type, { ...u, marketingSuppressed: suppressedIds.has(u.id), newsletterSubscribed: subscribedIds.has(u.id) }) }))
    const planned = basePlans.map(({ u, plan }) => ({ u, plan: narrowPlan(plan, channel) }))
    const counts = countPlans(planned.map((entry) => entry.plan))
    // Clients who could receive a channel by their own settings, left out by the admin's choice.
    const channelNotChosen = {
      app: basePlans.filter((entry, i) => entry.plan.app && !planned[i].plan.app).length,
      email: basePlans.filter((entry, i) => entry.plan.email && !planned[i].plan.email).length,
    }
    const ineligibleSkipped = userIds.length - users.length
    // Promo email always carries a signed unsubscribe link; without the secret none is sent.
    const unsubscribeRequired = type === 'promo' && counts.email > 0
    const unsubscribeAvailable = marketingUnsubAvailable()
    if (dryRun) {
      // Selected ids that would receive nothing (not eligible at all, or no channel for this type).
      const reachable = new Set(planned.filter((entry) => entry.plan.app || entry.plan.email).map((entry) => entry.u.id))
      const unreachableIds = userIds.filter((id) => !reachable.has(id))
      return NextResponse.json({ ok: true, dryRun: true, type, channel, selected: userIds.length, ineligibleSkipped, ...counts, channelNotChosen, unreachableIds, unsubscribeAvailable: !unsubscribeRequired || unsubscribeAvailable })
    }

    const title = typeof body?.title === 'string' ? body.title.trim() : ''
    const message = typeof body?.message === 'string' ? body.message.trim() : ''
    const rawLink = typeof body?.link === 'string' ? body.link.trim() : ''
    const attachments = Array.isArray(body?.attachments) ? body.attachments.filter((item): item is AssetInput => typeof item === 'object' && item !== null && typeof (item as AssetInput).path === 'string' && typeof (item as AssetInput).name === 'string') : []
    if (!title || title.length > TITLE_MAX) return NextResponse.json({ error: !title ? 'title_required' : 'title_too_long', max: TITLE_MAX }, { status: 400 })
    if (!message || message.length > MESSAGE_MAX) return NextResponse.json({ error: !message ? 'message_required' : 'message_too_long', max: MESSAGE_MAX }, { status: 400 })
    if (rawLink && !isSafeInternalPath(rawLink)) return NextResponse.json({ error: 'invalid_link' }, { status: 400 })
    if (attachments.length > 3 || attachments.some((item) => !assetName(item.path) || !item.name.trim() || item.name.length > 150)) return NextResponse.json({ error: 'invalid_attachments', max: 3 }, { status: 400 })
    if (unsubscribeRequired && !unsubscribeAvailable) {
      logApiError('admin_notification_unsubscribe_secret_missing')
      return NextResponse.json({ error: 'unsubscribe_unavailable' }, { status: 503 })
    }
    const link = rawLink || null
    const requestedNames = attachments.map((item) => assetName(item.path) as string)
    const assets = requestedNames.length ? await prisma.mediaAsset.findMany({ where: { name: { in: requestedNames } }, select: { name: true, mimeType: true, size: true, data: true } }) : []
    if (assets.length !== new Set(requestedNames).size) return NextResponse.json({ error: 'asset_not_found' }, { status: 400 })
    const attachmentAssets = attachments.map((item) => ({ item, asset: assets.find((asset) => asset.name === assetName(item.path))! }))
    if (attachmentAssets.reduce((sum, entry) => sum + entry.asset.size, 0) > 20 * 1024 * 1024) return NextResponse.json({ error: 'attachments_too_large' }, { status: 400 })

    const appRecipients = planned.filter((entry) => entry.plan.app).map((entry) => entry.u)
    // One email per address, even if several accounts share it (e.g. in different case).
    const emailAddresses = new Set<string>()
    const emailRecipients = planned.filter((entry) => entry.plan.email).map((entry) => entry.u).filter((u) => {
      const address = u.email.trim().toLowerCase()
      if (emailAddresses.has(address)) return false
      emailAddresses.add(address)
      return true
    })
    const now = new Date()
    if (appRecipients.length) await prisma.userNotification.createMany({ data: appRecipients.map((u) => ({ userId: u.id, type, title, message, link, attachments, channel: u.notificationChannel, createdAt: now })) })
    let emailsSent = 0; let emailsFailed = 0; let stoppedOptedOut = 0; let stoppedNoConsent = 0
    if (emailRecipients.length) {
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? ''
      const baseUrl = type === 'promo' ? getSiteUrl() : ''
      const fullLink = link ? `${siteUrl.replace(/\/$/u, '')}${link}` : null
      const emailAttachments = attachmentAssets.map(({ item, asset }) => ({ filename: item.name, content: Buffer.from(asset.data), contentType: asset.mimeType }))
      const sendOne = (u: typeof emailRecipients[number]) => {
        if (type !== 'promo') {
          const letter = renderNotificationEmail({ title, message, type, link: fullLink, unsubUrl: null })
          return sendMarketingEmail(u.email, title, letter.html, { category: 'admin_notification', userId: u.id }, { attachments: emailAttachments, text: letter.text })
        }
        // Promo is a marketing email: the basis (account consent or a confirmed newsletter
        // sign-up, as for broadcasts) and the opt-out are re-read right before SMTP.
        const unsubUrl = marketingUnsubUrl(u.email, baseUrl)
        const letter = renderNotificationEmail({ title, message, type, link: fullLink, unsubUrl })
        return sendMarketingEmail(u.email, title, letter.html, { category: 'admin_notification', userId: u.id, consent: 'user_or_newsletter' }, { attachments: emailAttachments, listUnsubscribeUrl: unsubUrl, text: letter.text })
      }
      for (let i = 0; i < emailRecipients.length; i += EMAIL_CONCURRENCY) {
        const results = await Promise.allSettled(emailRecipients.slice(i, i + EMAIL_CONCURRENCY).map(sendOne))
        emailsSent += results.filter((r) => r.status === 'fulfilled' && r.value === 'sent').length
        stoppedOptedOut += results.filter((r) => r.status === 'fulfilled' && r.value === 'suppressed').length
        stoppedNoConsent += results.filter((r) => r.status === 'fulfilled' && r.value === 'no_consent').length
        emailsFailed += results.filter((r) => r.status === 'rejected').length
      }
    }
    const result = {
      selected: userIds.length, ineligibleSkipped, channel, channelNotChosen, appDelivered: appRecipients.length,
      emailsPlanned: counts.email, emailsSent, emailsFailed,
      // Planned accounts sharing an address with another planned account: one email per address.
      emailsSharedAddress: counts.email - emailRecipients.length,
      appExcluded: counts.appExcluded, emailExcluded: counts.emailExcluded,
      // Changed between planning and SMTP (a block or a withdrawal during the send).
      emailsStoppedAtSend: { opted_out: stoppedOptedOut, no_consent: stoppedNoConsent },
    }
    await prisma.$transaction(async (tx) => appendServerAudit(tx, req, caller, { action: 'notification.delivery_completed', entityType: 'notification_batch', entityId: `batch:${now.toISOString()}`, after: { ...result, title, type, link, delivery: type === 'promo' ? 'marketing_consent' : 'customer_preferences' } }))
    return NextResponse.json({ ok: true, ...result })
  } catch (error) {
    logApiError('[admin/notifications/send]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
