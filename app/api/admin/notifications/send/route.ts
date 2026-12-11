import { NextRequest, NextResponse } from 'next/server'
import { escapeHtml as escHtml } from '@/lib/escape-html'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { appendServerAudit } from '@/lib/server-audit'
import { prisma } from '@/lib/prisma'
import { newsletterSubscriberUserIds, sendMarketingEmail, suppressedUserIds } from '@/lib/marketing-suppression'
import { marketingUnsubAvailable, marketingUnsubUrl } from '@/lib/newsletter-store'
import { getSiteUrl } from '@/lib/site-url'
import { NOTIFICATION_TYPES, countPlans, planRecipient, type NotificationType } from '@/lib/notification-eligibility'

export const runtime = 'nodejs'
const MAX_RECIPIENTS = 500
const TITLE_MAX = 150
const MESSAGE_MAX = 5000
const EMAIL_CONCURRENCY = 5
type AllowedType = NotificationType
const TYPE_COLOR: Record<AllowedType, string> = { info: '#4f46e5', success: '#059669', warning: '#d97706', promo: '#7c3aed' }

function isSafeInternalPath(value: string): boolean {
  return /^\/(?!\/)/u.test(value) && !/[\u0000-\u001f\u007f]/u.test(value)
}
type AssetInput = { path: string; name: string }
function assetName(value: string): string | null {
  const match = /^\/api\/media\/([^/?#]+)$/u.exec(value)
  try { return match ? decodeURIComponent(match[1]) : null } catch { return null }
}
function buildHtml(title: string, message: string, type: AllowedType, link: string | null, siteUrl: string, unsubUrl: string | null): string {
  const accent = TYPE_COLOR[type]
  const fullLink = link ? `${siteUrl.replace(/\/$/u, '')}${link}` : null
  const unsub = unsubUrl ? escHtml(unsubUrl) : null
  const footer = unsub
    ? `<hr style="margin:28px 0;border:none;border-top:1px solid #e5e7eb"/><p style="font-size:12px;color:#9ca3af;margin:0"><a href="${unsub}" style="color:#6b7280">Atteikties no reklāmas e-pastiem</a> / <a href="${unsub}" style="color:#6b7280">Отписаться от рекламных писем</a> / <a href="${unsub}" style="color:#6b7280">Unsubscribe from marketing emails</a></p>`
    : ''
  return `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px"><div style="border-left:4px solid ${accent};padding:16px 20px;background:#f9fafb;border-radius:0 8px 8px 0;margin-bottom:16px"><h2>${escHtml(title)}</h2><p>${escHtml(message)}</p></div>${fullLink ? `<a href="${escHtml(fullLink)}">Open</a>` : ''}${footer}</div>`
}

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const caller = await requireAdminPermission('marketing.manage')
    if (!caller || caller instanceof NextResponse || caller.platformRole !== 'admin') return caller instanceof NextResponse ? caller : NextResponse.json({ error: 'forbidden' }, { status: 403 })
    const body = await req.json().catch(() => null) as { userIds?: unknown; title?: unknown; message?: unknown; type?: unknown; link?: unknown; attachments?: unknown; dryRun?: unknown } | null
    const userIds = [...new Set(Array.isArray(body?.userIds) ? body.userIds.filter((id): id is string => typeof id === 'string' && id.length > 0) : [])]
    const type: AllowedType = NOTIFICATION_TYPES.includes(body?.type as AllowedType) ? body?.type as AllowedType : 'info'
    const dryRun = body?.dryRun === true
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
    const planned = users.map((u) => ({ u, plan: planRecipient(type, { ...u, marketingSuppressed: suppressedIds.has(u.id), newsletterSubscribed: subscribedIds.has(u.id) }) }))
    const counts = countPlans(planned.map((entry) => entry.plan))
    const ineligibleSkipped = userIds.length - users.length
    // Promo email always carries a signed unsubscribe link; without the secret none is sent.
    const unsubscribeRequired = type === 'promo' && counts.email > 0
    const unsubscribeAvailable = marketingUnsubAvailable()
    if (dryRun) {
      // Selected ids that would receive nothing (not eligible at all, or no channel for this type).
      const reachable = new Set(planned.filter((entry) => entry.plan.app || entry.plan.email).map((entry) => entry.u.id))
      const unreachableIds = userIds.filter((id) => !reachable.has(id))
      return NextResponse.json({ ok: true, dryRun: true, type, selected: userIds.length, ineligibleSkipped, ...counts, unreachableIds, unsubscribeAvailable: !unsubscribeRequired || unsubscribeAvailable })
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
      const emailAttachments = attachmentAssets.map(({ item, asset }) => ({ filename: item.name, content: Buffer.from(asset.data), contentType: asset.mimeType }))
      const sendOne = (u: typeof emailRecipients[number]) => {
        if (type !== 'promo') {
          return sendMarketingEmail(u.email, title, buildHtml(title, message, type, link, siteUrl, null), { category: 'admin_notification', userId: u.id }, { attachments: emailAttachments })
        }
        // Promo is a marketing email: the basis (account consent or a confirmed newsletter
        // sign-up, as for broadcasts) and the opt-out are re-read right before SMTP.
        const unsubUrl = marketingUnsubUrl(u.email, baseUrl)
        return sendMarketingEmail(u.email, title, buildHtml(title, message, type, link, siteUrl, unsubUrl), { category: 'admin_notification', userId: u.id, consent: 'user_or_newsletter' }, { attachments: emailAttachments, listUnsubscribeUrl: unsubUrl })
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
      selected: userIds.length, ineligibleSkipped, appDelivered: appRecipients.length,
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
