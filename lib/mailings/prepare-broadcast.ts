import 'server-only'

import { logApiError } from '@/lib/observability'
import { sendMarketingCampaignOnce } from '@/lib/marketing-suppression'
import { getSiteUrl } from '@/lib/site-url'
import { getMarketingConsentedSet, getMarketingOptedOutSet, marketingUnsubAvailable, marketingUnsubUrl } from '@/lib/newsletter-store'
import { CUSTOMER_SEGMENTS, type CustomerSegment } from '@/lib/admin/customer-segments'
import { BROADCAST_LISTS, broadcastAudienceKey, getBroadcastAudienceCount, getBroadcastRecipients, type BroadcastAudience, type BroadcastList } from '@/lib/admin/broadcast-audience'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import {
  BROADCAST_BANNER_ALT_MAX_LENGTH, BROADCAST_BANNER_MAX_BYTES,
  broadcastBannerLink, broadcastBannerMime, isBroadcastBannerName,
} from '@/lib/broadcast-banner'
import {
  MAIL_LIMITS, applyDocumentVars, documentHasText, documentImageAssets, legacyBroadcastDocument, parseMailDocument, renderVars,
  type MailDocument,
} from '@/lib/mailings/document'
import { htmlByteLength, renderMailDocument } from '@/lib/mailings/render-document'
import { mailImageSrc, verifyMailImages } from '@/lib/mailings/document-assets'
import { countCampaign, rejectCampaign, type CampaignJob, type CampaignPlan, type CampaignPreparation, type CampaignPreparationFailure } from './campaign'

export type BroadcastCampaignInput = {
  recipients?: Recipient[]
  audience?: { segment?: CustomerSegment; list?: BroadcastList; emails?: unknown }
  subject?: string
  body?: string
  banner?: unknown
  /** MailDocument v1 (stage 3). Replaces `body` + `banner`, which stay accepted. */
  content?: unknown
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_RECIPIENTS = 500
type Recipient = { email: string; firstName: string; lastName: string }

/**
 * The old request form (plain text `body`, optional `banner`) as a MailDocument, with the old
 * error codes. It goes through the same document limits: content is never cut down silently.
 */
async function legacyDocument(rawBody: unknown, rawBanner: unknown, db: ExtendedTransactionClient): Promise<MailDocument | CampaignPreparationFailure> {
  const bodyText = typeof rawBody === 'string' ? rawBody.trim() : ''
  if (!bodyText) return rejectCampaign(400, { error: 'body_required' })

  let banner: { asset: string; alt: string; link: string } | null = null
  if (rawBanner !== undefined) {
    if (!rawBanner || typeof rawBanner !== 'object' || Array.isArray(rawBanner)) {
      return rejectCampaign(400, { error: 'invalid_banner' })
    }
    const { name, alt, link } = rawBanner as Record<string, unknown>
    if (typeof name !== 'string' || !isBroadcastBannerName(name) ||
        typeof alt !== 'string' || !alt.trim() || alt.length > BROADCAST_BANNER_ALT_MAX_LENGTH ||
        (link !== undefined && typeof link !== 'string')) {
      return rejectCampaign(400, { error: 'invalid_banner' })
    }
    const target = broadcastBannerLink(link ?? '')
    if (target === null) return rejectCampaign(400, { error: 'invalid_banner_link' })

    // Only immutable assets produced by the broadcast upload can be referenced.
    const asset = await db.mediaAsset.findUnique({ where: { name }, select: { size: true, mimeType: true } })
    if (!asset || asset.size <= 0 || asset.size > BROADCAST_BANNER_MAX_BYTES ||
        !broadcastBannerMime(asset.mimeType) || !name.endsWith(asset.mimeType === 'image/jpeg' ? '.jpg' : '.png')) {
      return rejectCampaign(400, { error: 'invalid_banner_asset' })
    }
    banner = { asset: name, alt: alt.trim(), link: target }
  }
  const parsed = parseMailDocument(legacyBroadcastDocument(bodyText, banner))
  if (!parsed.ok) return rejectCampaign(400, { error: parsed.error, path: parsed.path, reason: parsed.reason, max: parsed.max })
  return parsed.doc
}

/** Resolve the current audience and build the delivery plan. The caller authorizes and claims the send. */
export async function prepareBroadcastCampaign(body: BroadcastCampaignInput, db: ExtendedTransactionClient = prisma): Promise<CampaignPreparation> {
  // Every broadcast email carries a signed unsubscribe link: refuse before the send is
  // claimed in the audit, instead of failing on the first recipient.
  if (!marketingUnsubAvailable()) {
    logApiError('broadcast_unsubscribe_secret_missing')
    return rejectCampaign(503, { error: 'unsubscribe_unavailable' })
  }

  const subject = typeof body.subject === 'string' ? body.subject.trim() : ''
  if (!subject)           return rejectCampaign(400, { error: 'subject_required' })
  if (subject.length > MAIL_LIMITS.subject) return rejectCampaign(400, { error: 'subject_too_long', max: MAIL_LIMITS.subject })

  let doc: MailDocument
  if (body.content !== undefined) {
    // A document replaces the old fields; both at once would leave it unclear what is sent.
    if (body.body !== undefined || body.banner !== undefined) return rejectCampaign(400, { error: 'invalid_document', reason: 'mixed_fields' })
    const parsed = parseMailDocument(body.content)
    if (!parsed.ok) return rejectCampaign(400, { error: parsed.error, path: parsed.path, reason: parsed.reason, max: parsed.max })
    if (!documentHasText(parsed.doc)) return rejectCampaign(400, { error: 'body_required' })
    if (!await verifyMailImages(documentImageAssets(parsed.doc), db)) return rejectCampaign(400, { error: 'invalid_image_asset' })
    doc = parsed.doc
  } else {
    const legacy = await legacyDocument(body.body, body.banner, db)
    if ('kind' in legacy) return legacy
    doc = legacy
  }
  const assetSrc = mailImageSrc(getSiteUrl())
  if (documentImageAssets(doc).length && !assetSrc) {
    return rejectCampaign(503, { error: 'banner_https_unavailable' })
  }

  if (body.audience !== undefined && (typeof body.audience !== 'object' || body.audience === null || Array.isArray(body.audience))) {
    return rejectCampaign(400, { error: 'invalid_audience' })
  }
  const requestedSegment = body.audience?.segment
  if (requestedSegment !== undefined && !CUSTOMER_SEGMENTS.includes(requestedSegment)) {
    return rejectCampaign(400, { error: 'invalid_segment' })
  }
  const requestedList = body.audience?.list
  if (requestedList !== undefined && (!BROADCAST_LISTS.includes(requestedList) || requestedSegment)) {
    return rejectCampaign(400, { error: 'invalid_audience' })
  }
  // Addresses picked by hand from a list: only a narrowing of that list. The server still
  // selects by the list's rules, so a picked address that is not (or no longer) eligible is
  // left out and counted, never sent to. More than the limit is refused, never cut down.
  const requestedEmails = body.audience?.emails
  if (requestedEmails !== undefined && (!requestedList || !Array.isArray(requestedEmails)
    || requestedEmails.some((email) => typeof email !== 'string' || email.length > 320))) {
    return rejectCampaign(400, { error: 'invalid_audience' })
  }
  const pickedEmails = Array.isArray(requestedEmails)
    ? [...new Set((requestedEmails as string[]).map((email) => email.trim().toLowerCase()).filter(Boolean))]
    : null
  if (pickedEmails && pickedEmails.length === 0) return rejectCampaign(400, { error: 'no_recipients' })
  if (pickedEmails && pickedEmails.length > MAX_RECIPIENTS) {
    return rejectCampaign(400, { error: 'too_many_recipients', max: MAX_RECIPIENTS, selected: pickedEmails.length })
  }
  const audience: BroadcastAudience | null = body.audience
    ? (requestedList ? { list: requestedList, ...(pickedEmails ? { emails: pickedEmails } : {}) } : { segment: requestedSegment })
    : null
  // An audience is selected on the server (lib/admin/broadcast-audience.ts): segment, then a
  // marketing basis, then no opt-out, one per address, and only then the limit. A segment with
  // thousands of order addresses but few with consent can be sent to.
  const [serverRecipients, audienceCount] = audience
    ? await Promise.all([getBroadcastRecipients(audience, MAX_RECIPIENTS + 1), pickedEmails ? null : getBroadcastAudienceCount(audience)])
    : [Array.isArray(body.recipients) ? body.recipients : [], null]
  // One email per address: several accounts or bases for the same address (consent and a
  // newsletter sign-up, or the same address in different case) never mean two copies.
  const seen = new Set<string>()
  const recipients = serverRecipients.filter((r) => {
    if (typeof r?.email !== 'string' || !EMAIL_RE.test(r.email)) return false
    const address = r.email.trim().toLowerCase()
    if (seen.has(address)) return false
    seen.add(address)
    return true
  })
  // Picked addresses the list's rules did not select (no basis, opt-out, undeliverable, not in it).
  const notEligible = pickedEmails ? pickedEmails.length - recipients.length : 0
  if (recipients.length === 0) return rejectCampaign(400, { error: 'no_recipients', ...(pickedEmails ? { notEligible } : {}) })
  if (recipients.length > MAX_RECIPIENTS)
    return rejectCampaign(400, { error: 'too_many_recipients', max: MAX_RECIPIENTS, eligible: audienceCount?.eligible ?? recipients.length })

  // One letter per recipient: personalised text, the recipient's signed unsubscribe link.
  const baseUrl = getSiteUrl()
  const letterFor = (recipient: Recipient) => {
    const vars: Record<string, string> = { first_name: recipient.firstName, last_name: recipient.lastName, email: recipient.email }
    const unsubUrl = marketingUnsubUrl(recipient.email, baseUrl)
    return {
      unsubUrl,
      subject: renderVars(subject, vars),
      letter: renderMailDocument(applyDocumentVars(doc, vars), { siteUrl: baseUrl, assetSrc: assetSrc ?? (() => ''), unsubUrl }),
    }
  }

  // Honour prior opt-outs — never mail an address that unsubscribed (GDPR Art. 7(3)).
  // For an audience these re-check the selection (a change meanwhile still applies).
  const optedOut = await getMarketingOptedOutSet(recipients.map((r) => r.email))
  // A broadcast is a marketing email: only addresses with marketing consent (account
  // consent or a newsletter sign-up) receive it; the rest are skipped and counted.
  const consented = await getMarketingConsentedSet(recipients.map((r) => r.email))
  // The final HTML of every letter (personalisation and footer included) must fit the limit;
  // checked before the send is claimed, so nothing is half sent.
  const tooLarge = recipients.some((r) => !optedOut.has(r.email.toLowerCase()) && consented.has(r.email.trim().toLowerCase())
    && htmlByteLength(letterFor(r).letter.html) > MAIL_LIMITS.renderedHtmlBytes)
  if (tooLarge) return rejectCampaign(400, { error: 'rendered_too_large', max: MAIL_LIMITS.renderedHtmlBytes })

  const sample = applyDocumentVars(doc, { first_name: 'Sample', last_name: 'Recipient', email: 'recipient@example.test' })
  const preview = renderMailDocument(sample, { siteUrl: baseUrl, assetSrc: assetSrc ?? (() => ''), unsubUrl: new URL('/lv', baseUrl).href })
  const jobs: CampaignJob[] = recipients.map(recipient => {
    const address = recipient.email.trim().toLowerCase()
    const excludedReason = optedOut.has(address) ? 'suppressed' : consented.has(address) ? undefined : 'no_consent'
    return {
      channel: 'email', email: address, excludedReason,
      submit: (correlationId, check) => {
        const { unsubUrl, subject: personalSubject, letter } = letterFor(recipient)
        return sendMarketingCampaignOnce(address, personalSubject, letter.html, {
          category: 'broadcast', consent: 'user_or_newsletter',
        }, { correlationId, listUnsubscribeUrl: unsubUrl, text: letter.text }, check)
      },
    }
  })
  for (const address of pickedEmails ?? []) {
    if (!seen.has(address)) jobs.push({ channel: 'email', email: address, excludedReason: 'not_eligible' })
  }
  const plan: CampaignPlan = {
    scenario: 'marketing', access: 'marketing_email', channels: ['email'], jobs,
    audience: !audience || pickedEmails ? { kind: 'manual' } : 'list' in audience
      ? { kind: 'list', key: audience.list } : { kind: 'segment', key: broadcastAudienceKey(audience) },
    content: { version: 1, subject, document: doc, type: 'promo', card: { title: '', message: '', image: '', link: '' } },
    preview, attachments: [],
    response: groups => ({
      sent: countCampaign(groups, 'email', ['smtp_accepted']),
      failed: countCampaign(groups, 'email', ['failed_confirmed', 'smtp_unknown', 'not_started']),
      unknown: countCampaign(groups, 'email', ['smtp_unknown']),
      skipped: countCampaign(groups, 'email', ['skipped']) - notEligible,
      optedOut: countCampaign(groups, 'email', ['skipped'], 'suppressed'),
      noConsent: countCampaign(groups, 'email', ['skipped'], 'no_consent'),
      failedEmails: [], ...(pickedEmails ? { notEligible } : {}),
      ...(audienceCount ? { candidates: audienceCount.candidates, excludedAtSelection: audienceCount.candidates - audienceCount.eligible } : {}),
    }),
  }
  return { kind: 'ready', plan }
}
