import 'server-only'

import { logApiError } from '@/lib/observability'
import type { ExtendedTransactionClient } from '@/lib/prisma'
import { prisma } from '@/lib/prisma'
import { newsletterSubscriberUserIds, sendMarketingCampaignOnce, suppressedUserIds } from '@/lib/marketing-suppression'
import { marketingUnsubAvailable, marketingUnsubUrl } from '@/lib/newsletter-store'
import { getSiteUrl } from '@/lib/site-url'
import { NOTIFICATION_TYPES, countPlans, isNotificationChannelChoice, narrowPlan, planRecipient, type NotificationChannelChoice, type NotificationType } from '@/lib/notification-eligibility'
import { NOTIFICATION_ACCENT, OPEN_LINK_TEXT } from '@/lib/mailings/render-email'
import { MAIL_LIMITS, accountMailVars, applyDocumentVars, documentHasText, documentImageAssets, legacyNotificationDocument, parseMailDocument, renderVars, type MailDocument } from '@/lib/mailings/document'
import { htmlByteLength, renderMailDocument } from '@/lib/mailings/render-document'
import { mailImageSrc, verifyMailImages } from '@/lib/mailings/document-assets'
import { isBroadcastBannerName } from '@/lib/broadcast-banner'
import { countCampaign, rejectCampaign, type CampaignJob, type CampaignPlan, type CampaignPreparation } from './campaign'

export type AccountCampaignInput = {
  userIds?: unknown
  title?: unknown
  message?: unknown
  type?: unknown
  link?: unknown
  attachments?: unknown
  dryRun?: unknown
  channel?: unknown
  email?: unknown
  app?: unknown
} | null

const MAX_RECIPIENTS = 500
const TITLE_MAX = 150
const MESSAGE_MAX = 5000
const EMAIL_CONCURRENCY = 5
type AllowedType = NotificationType

function isSafeInternalPath(value: string): boolean {
  return /^\/(?!\/)/u.test(value) && !/[\u0000-\u001f\u007f]/u.test(value)
}
type AssetInput = { path: string; name: string }
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
function assetName(value: string): string | null {
  const match = /^\/api\/media\/([^/?#]+)$/u.exec(value)
  try { return match ? decodeURIComponent(match[1]) : null } catch { return null }
}

/** Resolve account eligibility for preview or build a send plan using the same channel rules. */
export async function prepareAccountCampaign(
  body: AccountCampaignInput, db: ExtendedTransactionClient = prisma,
): Promise<CampaignPreparation | { kind: 'preview'; body: Record<string, unknown> }> {
  const userIds = [...new Set(Array.isArray(body?.userIds) ? body.userIds.filter((id): id is string => typeof id === 'string' && id.length > 0) : [])]
  const type: AllowedType = NOTIFICATION_TYPES.includes(body?.type as AllowedType) ? body?.type as AllowedType : 'info'
  const dryRun = body?.dryRun === true
  // The admin's channel choice only narrows each client's plan (absent = both, as before).
  if (body?.channel !== undefined && !isNotificationChannelChoice(body.channel)) return rejectCampaign(400, { error: 'invalid_channel' })
  const channel: NotificationChannelChoice = isNotificationChannelChoice(body?.channel) ? body.channel : 'both'
  if (!userIds.length) return rejectCampaign(400, { error: 'no_recipients' })
  if (userIds.length > MAX_RECIPIENTS) return rejectCampaign(400, { error: 'too_many_recipients', max: MAX_RECIPIENTS })

  // Planned from the database on every call (preview and send alike): the page's badges
  // are only a hint, this is what decides who receives what.
  const users = await db.user.findMany({
    where: {
      id: { in: userIds },
      platformRole: 'customer',
      mustChangePassword: false,
      NOT: [
        { email: { endsWith: '@client.local', mode: 'insensitive' } },
        { email: { endsWith: '@deleted.invalid', mode: 'insensitive' } },
      ],
    },
    select: { id: true, email: true, name: true, notificationChannel: true, notificationsSubscribed: true, marketingConsent: true },
  })
  const userIdsFound = users.map((u) => u.id)
  const [suppressedIds, subscribedIds] = await Promise.all([
    suppressedUserIds(db, userIdsFound).then((list) => new Set(list)),
    newsletterSubscriberUserIds(db, userIdsFound).then((list) => new Set(list)),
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
    // Letters actually sent: one per address, even if several planned accounts share it.
    const emailAddresses = new Set(planned.filter((entry) => entry.plan.email).map((entry) => entry.u.email.trim().toLowerCase())).size
    return { kind: 'preview', body: {
      ok: true, dryRun: true, type, channel, selected: userIds.length, ineligibleSkipped, ...counts,
      emailAddresses, channelNotChosen, unreachableIds, unsubscribeAvailable: !unsubscribeRequired || unsubscribeAvailable,
    } }
  }

  // Stage 3: `email` ({ subject, content: MailDocument }) and `app` ({ title, message, link, image },
  // the account card) are separate views of one notification. The old title/message/link stay
  // accepted and, when the new fields are absent, are used for both as before.
  if (body?.email !== undefined && !isRecord(body.email)) return rejectCampaign(400, { error: 'invalid_email' })
  if (body?.app !== undefined && !isRecord(body.app)) return rejectCampaign(400, { error: 'invalid_app' })
  const emailInput = body?.email as Record<string, unknown> | undefined
  const appInput = body?.app as Record<string, unknown> | undefined
  const title = trimmed(appInput?.title ?? body?.title)
  const message = trimmed(appInput?.message ?? body?.message)
  const rawLink = trimmed(appInput?.link ?? body?.link)
  const appImage = appInput?.image
  const hasDocument = emailInput?.content !== undefined
  // The account text is needed when an account card is created, or when it is also the email (old form).
  const needsAppText = !hasDocument || planned.some((entry) => entry.plan.app)
  const attachments = Array.isArray(body?.attachments) ? body.attachments.filter((item): item is AssetInput => typeof item === 'object' && item !== null && typeof (item as AssetInput).path === 'string' && typeof (item as AssetInput).name === 'string') : []
  if (!title || title.length > TITLE_MAX) return rejectCampaign(400, { error: !title ? 'title_required' : 'title_too_long', max: TITLE_MAX })
  if ((needsAppText && !message) || message.length > MESSAGE_MAX) return rejectCampaign(400, { error: !message ? 'message_required' : 'message_too_long', max: MESSAGE_MAX })
  if (rawLink && !isSafeInternalPath(rawLink)) return rejectCampaign(400, { error: 'invalid_link' })
  if (appImage !== undefined && (typeof appImage !== 'string' || !isBroadcastBannerName(appImage))) return rejectCampaign(400, { error: 'invalid_app_image' })
  const emailSubject = emailInput?.subject !== undefined ? trimmed(emailInput.subject) : title
  if (!emailSubject || emailSubject.length > MAIL_LIMITS.subject) return rejectCampaign(400, { error: !emailSubject ? 'subject_required' : 'subject_too_long', max: MAIL_LIMITS.subject })
  // The email content: the document, or the old title/message/link converted to one. Same limits.
  const parsed = parseMailDocument(hasDocument ? emailInput?.content : legacyNotificationDocument(title, message, rawLink || null, OPEN_LINK_TEXT))
  if (!parsed.ok) return rejectCampaign(400, { error: parsed.error, path: parsed.path, reason: parsed.reason, max: parsed.max })
  const doc: MailDocument = parsed.doc
  if (!documentHasText(doc)) return rejectCampaign(400, { error: 'body_required' })
  const imageAssets = documentImageAssets(doc)
  if (!await verifyMailImages([...imageAssets, ...(typeof appImage === 'string' ? [appImage] : [])], db)) return rejectCampaign(400, { error: 'invalid_image_asset' })
  const assetSrc = mailImageSrc(getSiteUrl())
  if (imageAssets.length && !assetSrc) return rejectCampaign(503, { error: 'image_https_unavailable' })
  if (attachments.length > 3 || attachments.some((item) => !assetName(item.path) || !item.name.trim() || item.name.length > 150)) return rejectCampaign(400, { error: 'invalid_attachments', max: 3 })
  if (unsubscribeRequired && !unsubscribeAvailable) {
    logApiError('admin_notification_unsubscribe_secret_missing')
    return rejectCampaign(503, { error: 'unsubscribe_unavailable' })
  }
  const link = rawLink || null
  const requestedNames = attachments.map((item) => assetName(item.path) as string)
  const assets = requestedNames.length ? await db.mediaAsset.findMany({ where: { name: { in: requestedNames } }, select: { name: true, mimeType: true, size: true, data: true } }) : []
  if (assets.length !== new Set(requestedNames).size) return rejectCampaign(400, { error: 'asset_not_found' })
  const attachmentAssets = attachments.map((item) => ({ item, asset: assets.find((asset) => asset.name === assetName(item.path))! }))
  if (attachmentAssets.reduce((sum, entry) => sum + entry.asset.size, 0) > 20 * 1024 * 1024) return rejectCampaign(400, { error: 'attachments_too_large' })

  // One email per address, even if several accounts share it (e.g. in different case).
  const emailAddresses = new Set<string>()
  const emailRecipients = planned.filter((entry) => entry.plan.email).map((entry) => entry.u).filter((u) => {
    const address = u.email.trim().toLowerCase()
    if (emailAddresses.has(address)) return false
    emailAddresses.add(address)
    return true
  })
  // One letter per address; promo carries the recipient's signed unsubscribe link.
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? ''
  const baseUrl = type === 'promo' ? getSiteUrl() : ''
  const letterFor = (u: typeof emailRecipients[number]) => {
    const unsubUrl = type === 'promo' ? marketingUnsubUrl(u.email, baseUrl) : null
    // A document (stage 3) is personalised like a broadcast: {first_name} {last_name} {email} in
    // the subject and text. The old form is sent as written, as before.
    const vars = hasDocument ? accountMailVars(u.name, u.email) : null
    return {
      unsubUrl,
      subject: vars ? renderVars(emailSubject, vars) : emailSubject,
      letter: renderMailDocument(vars ? applyDocumentVars(doc, vars) : doc, { siteUrl, assetSrc: assetSrc ?? (() => ''), unsubUrl, accent: NOTIFICATION_ACCENT[type] }),
    }
  }
  // Final HTML size (footer included), checked before anything is delivered.
  if (emailRecipients.some((u) => htmlByteLength(letterFor(u).letter.html) > MAIL_LIMITS.renderedHtmlBytes)) {
    return rejectCampaign(400, { error: 'rendered_too_large', max: MAIL_LIMITS.renderedHtmlBytes })
  }
  const imageUrl = typeof appImage === 'string' ? `/api/media/${appImage}` : undefined
  const eligibleEmailIds = new Set(emailRecipients.map(u => u.id))
  const sampleDoc = hasDocument
    ? applyDocumentVars(doc, accountMailVars('Sample Recipient', 'recipient@example.test')) : doc
  const preview = renderMailDocument(sampleDoc, {
    siteUrl, assetSrc: assetSrc ?? (() => ''), accent: NOTIFICATION_ACCENT[type],
    unsubUrl: type === 'promo' ? new URL('/lv', baseUrl).href : null,
  })
  const channels = channel === 'both' ? ['app', 'email'] as const : [channel]
  const jobs: CampaignJob[] = []
  const currentReason = async (db: ExtendedTransactionClient, id: string, address: string, medium: 'app' | 'email') => {
    const user = await db.user.findFirst({
      where: { id, platformRole: 'customer', mustChangePassword: false, email: address },
      select: { email: true, notificationChannel: true, notificationsSubscribed: true, marketingConsent: true },
    })
    if (!user || /@(?:client\.local|deleted\.invalid)$/iu.test(user.email)) return 'not_eligible'
    const [suppressed, subscribed] = await Promise.all([suppressedUserIds(db, [id]), newsletterSubscriberUserIds(db, [id])])
    const fresh = narrowPlan(planRecipient(type, { ...user, marketingSuppressed: suppressed.includes(id), newsletterSubscribed: subscribed.includes(id) }), channel)
    return fresh[medium] ? null : (medium === 'app' ? fresh.appReason : fresh.emailReason) ?? 'channel_not_chosen'
  }
  // Read the protected attachment bytes after the snapshot commits its references.
  let lockedAttachments: Promise<{ filename: string; content: Buffer; contentType: string }[]> | undefined
  const loadAttachments = async () => {
    const rows = requestedNames.length ? await prisma.mediaAsset.findMany({
      where: { name: { in: requestedNames } }, select: { name: true, mimeType: true, data: true },
    }) : []
    return attachments.map(item => {
      const asset = rows.find(row => row.name === assetName(item.path))
      if (!asset) throw new Error('mail_send_attachment_missing')
      return { filename: item.name, content: Buffer.from(asset.data), contentType: asset.mimeType }
    })
  }
  for (const medium of ['app', 'email'] as const) {
    for (const { u, plan } of planned) {
      if (medium === 'app') {
        jobs.push({
          channel: 'app', accountId: u.id,
          excludedReason: plan.app ? undefined : plan.appReason ?? 'channel_not_chosen',
          create: async tx => {
            const reason = await currentReason(tx, u.id, u.email, 'app')
            if (reason) return { reason }
            const notification = await tx.userNotification.create({
              data: { userId: u.id, type, title, message, link, imageUrl, attachments, channel: u.notificationChannel },
              select: { id: true },
            })
            return { notificationId: notification.id }
          },
        })
      } else {
        jobs.push({
          channel: 'email', accountId: u.id, email: u.email,
          excludedReason: !plan.email ? plan.emailReason ?? 'channel_not_chosen'
            : eligibleEmailIds.has(u.id) ? undefined : 'shared_address',
          eligible: () => currentReason(prisma, u.id, u.email, 'email'),
          submit: async (correlationId, check) => {
            const { unsubUrl, subject, letter } = letterFor(u)
            const files = await (lockedAttachments ??= loadAttachments()).catch(() => null)
            if (!files) return 'not_started'
            return sendMarketingCampaignOnce(u.email, subject, letter.html, {
              category: 'admin_notification', userId: u.id,
              ...(type === 'promo' ? { consent: 'user_or_newsletter' } : {}),
            }, {
              correlationId, text: letter.text, listUnsubscribeUrl: unsubUrl ?? undefined,
              attachments: files,
            }, check)
          },
        })
      }
    }
    for (let i = 0; i < ineligibleSkipped; i++) jobs.push({ channel: medium, excludedReason: 'not_eligible' })
  }
  const plan: CampaignPlan = {
    scenario: type === 'promo' ? 'marketing' : 'notification', access: 'notify',
    channels: [...channels], jobs, concurrency: EMAIL_CONCURRENCY, audience: { kind: 'accounts' },
    content: { version: 1, subject: emailSubject, document: doc, type, card: {
      title, message, link: rawLink, image: typeof appImage === 'string' ? appImage : '',
    } },
    preview, attachments: attachments.map(item => ({ name: assetName(item.path) as string, fileName: item.name })),
    response: groups => ({
      selected: userIds.length, ineligibleSkipped, channel, channelNotChosen,
      appDelivered: countCampaign(groups, 'app', ['app_created']),
      emailsPlanned: counts.email,
      emailsSent: countCampaign(groups, 'email', ['smtp_accepted']),
      emailsFailed: countCampaign(groups, 'email', ['failed_confirmed', 'smtp_unknown', 'not_started']),
      emailsUnknown: countCampaign(groups, 'email', ['smtp_unknown']),
      emailsSharedAddress: counts.email - emailRecipients.length,
      appExcluded: counts.appExcluded, emailExcluded: counts.emailExcluded,
      emailsStoppedAtSend: {
        opted_out: countCampaign(groups, 'email', ['skipped'], 'suppressed')
          + countCampaign(groups, 'email', ['skipped'], 'opted_out') - counts.emailExcluded.opted_out,
        no_consent: countCampaign(groups, 'email', ['skipped'], 'no_consent') - counts.emailExcluded.no_consent,
      },
    }),
  }
  return { kind: 'ready', plan }
}
