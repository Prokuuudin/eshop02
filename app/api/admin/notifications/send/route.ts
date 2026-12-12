import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { countCampaign, executeCampaign, readCampaignRequest, replayCampaign, type CampaignJob } from '@/lib/mailings/campaign'
import { MailSendAssetError } from '@/lib/mailings/send-store'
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
import { loadDraftForSend, readDraftRef } from '@/lib/mailings/draft-send'
import { accountBodyFromDraft } from '@/lib/mailings/draft-send-model'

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
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
function assetName(value: string): string | null {
  const match = /^\/api\/media\/([^/?#]+)$/u.exec(value)
  try { return match ? decodeURIComponent(match[1]) : null } catch { return null }
}
export async function POST(req: NextRequest): Promise<Response> {
  try {
    const caller = await requireAdminPermission('marketing.manage')
    if (!caller || caller instanceof NextResponse || caller.platformRole !== 'admin') return caller instanceof NextResponse ? caller : NextResponse.json({ error: 'forbidden' }, { status: 403 })
    type Body = { userIds?: unknown; title?: unknown; message?: unknown; type?: unknown; link?: unknown; attachments?: unknown; dryRun?: unknown; channel?: unknown; email?: unknown; app?: unknown } | null
    const raw = await req.json().catch(() => null) as Body
    const attempt = raw?.dryRun === true ? null : readCampaignRequest({ request: req, user: caller }, 'accounts', raw)
    if (raw?.dryRun !== true && !attempt) return NextResponse.json({ error: 'invalid_idempotency_key' }, { status: 400 })
    if (attempt) {
      const replay = await replayCampaign(attempt)
      if (replay) return NextResponse.json(replay.body, { status: replay.status })
    }
    // Stage 4b: `draftId` + `draftRevision` send the saved draft at that revision; the request is
    // then built from the draft (never from the form) and runs every check below. Without them the
    // request is handled as before.
    const draftRef = readDraftRef(raw)
    if (draftRef === 'invalid') return NextResponse.json({ error: 'invalid_draft' }, { status: 400 })
    let body: Body = raw
    if (draftRef) {
      if (raw?.dryRun === true) return NextResponse.json({ error: 'invalid_draft' }, { status: 400 })
      const loaded = await loadDraftForSend(draftRef, caller, 'accounts')
      if (!loaded.ok) {
        const raced = attempt ? await replayCampaign(attempt) : null
        return NextResponse.json(raced?.body ?? loaded.body, { status: raced?.status ?? loaded.status })
      }
      body = accountBodyFromDraft(loaded.content) as Body
    }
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
      select: { id: true, email: true, name: true, notificationChannel: true, notificationsSubscribed: true, marketingConsent: true },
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
      // Letters actually sent: one per address, even if several planned accounts share it.
      const emailAddresses = new Set(planned.filter((entry) => entry.plan.email).map((entry) => entry.u.email.trim().toLowerCase())).size
      return NextResponse.json({ ok: true, dryRun: true, type, channel, selected: userIds.length, ineligibleSkipped, ...counts, emailAddresses, channelNotChosen, unreachableIds, unsubscribeAvailable: !unsubscribeRequired || unsubscribeAvailable })
    }

    // Stage 3: `email` ({ subject, content: MailDocument }) and `app` ({ title, message, link, image },
    // the account card) are separate views of one notification. The old title/message/link stay
    // accepted and, when the new fields are absent, are used for both as before.
    if (body?.email !== undefined && !isRecord(body.email)) return NextResponse.json({ error: 'invalid_email' }, { status: 400 })
    if (body?.app !== undefined && !isRecord(body.app)) return NextResponse.json({ error: 'invalid_app' }, { status: 400 })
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
    if (!title || title.length > TITLE_MAX) return NextResponse.json({ error: !title ? 'title_required' : 'title_too_long', max: TITLE_MAX }, { status: 400 })
    if ((needsAppText && !message) || message.length > MESSAGE_MAX) return NextResponse.json({ error: !message ? 'message_required' : 'message_too_long', max: MESSAGE_MAX }, { status: 400 })
    if (rawLink && !isSafeInternalPath(rawLink)) return NextResponse.json({ error: 'invalid_link' }, { status: 400 })
    if (appImage !== undefined && (typeof appImage !== 'string' || !isBroadcastBannerName(appImage))) return NextResponse.json({ error: 'invalid_app_image' }, { status: 400 })
    const emailSubject = emailInput?.subject !== undefined ? trimmed(emailInput.subject) : title
    if (!emailSubject || emailSubject.length > MAIL_LIMITS.subject) return NextResponse.json({ error: !emailSubject ? 'subject_required' : 'subject_too_long', max: MAIL_LIMITS.subject }, { status: 400 })
    // The email content: the document, or the old title/message/link converted to one. Same limits.
    const parsed = parseMailDocument(hasDocument ? emailInput?.content : legacyNotificationDocument(title, message, rawLink || null, OPEN_LINK_TEXT))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error, path: parsed.path, reason: parsed.reason, max: parsed.max }, { status: 400 })
    const doc: MailDocument = parsed.doc
    if (!documentHasText(doc)) return NextResponse.json({ error: 'body_required' }, { status: 400 })
    const imageAssets = documentImageAssets(doc)
    if (!await verifyMailImages([...imageAssets, ...(typeof appImage === 'string' ? [appImage] : [])])) return NextResponse.json({ error: 'invalid_image_asset' }, { status: 400 })
    const assetSrc = mailImageSrc(getSiteUrl())
    if (imageAssets.length && !assetSrc) return NextResponse.json({ error: 'image_https_unavailable' }, { status: 503 })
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
      return NextResponse.json({ error: 'rendered_too_large', max: MAIL_LIMITS.renderedHtmlBytes }, { status: 400 })
    }
    if (!attempt) return NextResponse.json({ error: 'invalid_idempotency_key' }, { status: 400 })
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
    const result = await executeCampaign(attempt, {
      draft: draftRef, scenario: type === 'promo' ? 'marketing' : 'notification', access: 'notify',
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
    })
    return NextResponse.json(result.body, { status: result.status })
  } catch (error) {
    if (error instanceof MailSendAssetError) return NextResponse.json({ error: error.code }, { status: 400 })
    logApiError('mail_campaign_notification_failed')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
