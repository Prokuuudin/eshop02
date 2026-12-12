import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdmin } from "@/lib/server-auth"
import { sendMarketingCampaignOnce } from '@/lib/marketing-suppression'
import { getSiteUrl } from '@/lib/site-url'
import { getMarketingConsentedSet, getMarketingOptedOutSet, marketingUnsubAvailable, marketingUnsubUrl } from '@/lib/newsletter-store'
import { CUSTOMER_SEGMENTS, type CustomerSegment } from '@/lib/admin/customer-segments'
import { BROADCAST_LISTS, broadcastAudienceKey, getBroadcastAudienceCount, getBroadcastRecipients, type BroadcastAudience, type BroadcastList } from '@/lib/admin/broadcast-audience'
import { prisma } from '@/lib/prisma'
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
import { loadDraftForSend, readDraftRef } from '@/lib/mailings/draft-send'
import { broadcastBodyFromDraft } from '@/lib/mailings/draft-send-model'
import { countCampaign, executeCampaign, readCampaignRequest, replayCampaign, type CampaignJob } from '@/lib/mailings/campaign'

export const runtime = 'nodejs'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_RECIPIENTS = 500
type Recipient = { email: string; firstName: string; lastName: string }

/**
 * The old request form (plain text `body`, optional `banner`) as a MailDocument, with the old
 * error codes. It goes through the same document limits: content is never cut down silently.
 */
async function legacyDocument(rawBody: unknown, rawBanner: unknown): Promise<MailDocument | NextResponse> {
  const bodyText = typeof rawBody === 'string' ? rawBody.trim() : ''
  if (!bodyText) return NextResponse.json({ error: 'body_required' }, { status: 400 })

  let banner: { asset: string; alt: string; link: string } | null = null
  if (rawBanner !== undefined) {
    if (!rawBanner || typeof rawBanner !== 'object' || Array.isArray(rawBanner)) {
      return NextResponse.json({ error: 'invalid_banner' }, { status: 400 })
    }
    const { name, alt, link } = rawBanner as Record<string, unknown>
    if (typeof name !== 'string' || !isBroadcastBannerName(name) ||
        typeof alt !== 'string' || !alt.trim() || alt.length > BROADCAST_BANNER_ALT_MAX_LENGTH ||
        (link !== undefined && typeof link !== 'string')) {
      return NextResponse.json({ error: 'invalid_banner' }, { status: 400 })
    }
    const target = broadcastBannerLink(link ?? '')
    if (target === null) return NextResponse.json({ error: 'invalid_banner_link' }, { status: 400 })

    // Only immutable assets produced by the broadcast upload can be referenced.
    const asset = await prisma.mediaAsset.findUnique({ where: { name }, select: { size: true, mimeType: true } })
    if (!asset || asset.size <= 0 || asset.size > BROADCAST_BANNER_MAX_BYTES ||
        !broadcastBannerMime(asset.mimeType) || !name.endsWith(asset.mimeType === 'image/jpeg' ? '.jpg' : '.png')) {
      return NextResponse.json({ error: 'invalid_banner_asset' }, { status: 400 })
    }
    banner = { asset: name, alt: alt.trim(), link: target }
  }
  const parsed = parseMailDocument(legacyBroadcastDocument(bodyText, banner))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error, path: parsed.path, reason: parsed.reason, max: parsed.max }, { status: 400 })
  return parsed.doc
}

export async function POST(request: NextRequest): Promise<Response> {
  const actor = await requireAdmin()
  if (actor instanceof NextResponse) return actor

  try {
    type Body = {
      recipients?: Recipient[]
      audience?: { segment?: CustomerSegment; list?: BroadcastList; emails?: unknown }
      subject?: string
      body?: string
      banner?: unknown
      /** MailDocument v1 (stage 3). Replaces `body` + `banner`, which stay accepted. */
      content?: unknown
    }
    const raw = (await request.json()) as Body
    const attempt = readCampaignRequest({ request, user: actor }, 'broadcast', raw)
    if (!attempt) return NextResponse.json({ error: 'invalid_idempotency_key' }, { status: 400 })
    const replay = await replayCampaign(attempt, true)
    if (replay) return NextResponse.json(replay.body, { status: replay.status })
    // Stage 4b: `draftId` + `draftRevision` send the saved draft at that revision; the request is
    // then built from the draft (never from the form) and runs every check below. Without them the
    // request is handled as before.
    const draftRef = readDraftRef(raw)
    if (draftRef === 'invalid') return NextResponse.json({ error: 'invalid_draft' }, { status: 400 })
    let body: Body = raw
    if (draftRef) {
      const loaded = await loadDraftForSend(draftRef, actor, 'broadcast')
      if (!loaded.ok) {
        const raced = await replayCampaign(attempt, true)
        return NextResponse.json(raced?.body ?? loaded.body, { status: raced?.status ?? loaded.status })
      }
      body = broadcastBodyFromDraft(loaded.content) as Body
    }
    // Every broadcast email carries a signed unsubscribe link: refuse before the send is
    // claimed in the audit, instead of failing on the first recipient.
    if (!marketingUnsubAvailable()) {
      logApiError('broadcast_unsubscribe_secret_missing')
      return NextResponse.json({ error: 'unsubscribe_unavailable' }, { status: 503 })
    }

    const subject = typeof body.subject === 'string' ? body.subject.trim() : ''
    if (!subject)           return NextResponse.json({ error: 'subject_required' }, { status: 400 })
    if (subject.length > MAIL_LIMITS.subject) return NextResponse.json({ error: 'subject_too_long', max: MAIL_LIMITS.subject }, { status: 400 })

    let doc: MailDocument
    if (body.content !== undefined) {
      // A document replaces the old fields; both at once would leave it unclear what is sent.
      if (body.body !== undefined || body.banner !== undefined) return NextResponse.json({ error: 'invalid_document', reason: 'mixed_fields' }, { status: 400 })
      const parsed = parseMailDocument(body.content)
      if (!parsed.ok) return NextResponse.json({ error: parsed.error, path: parsed.path, reason: parsed.reason, max: parsed.max }, { status: 400 })
      if (!documentHasText(parsed.doc)) return NextResponse.json({ error: 'body_required' }, { status: 400 })
      if (!await verifyMailImages(documentImageAssets(parsed.doc))) return NextResponse.json({ error: 'invalid_image_asset' }, { status: 400 })
      doc = parsed.doc
    } else {
      const legacy = await legacyDocument(body.body, body.banner)
      if (legacy instanceof NextResponse) return legacy
      doc = legacy
    }
    const assetSrc = mailImageSrc(getSiteUrl())
    if (documentImageAssets(doc).length && !assetSrc) {
      return NextResponse.json({ error: 'banner_https_unavailable' }, { status: 503 })
    }

    if (body.audience !== undefined && (typeof body.audience !== 'object' || body.audience === null || Array.isArray(body.audience))) {
      return NextResponse.json({ error: 'invalid_audience' }, { status: 400 })
    }
    const requestedSegment = body.audience?.segment
    if (requestedSegment !== undefined && !CUSTOMER_SEGMENTS.includes(requestedSegment)) {
      return NextResponse.json({ error: 'invalid_segment' }, { status: 400 })
    }
    const requestedList = body.audience?.list
    if (requestedList !== undefined && (!BROADCAST_LISTS.includes(requestedList) || requestedSegment)) {
      return NextResponse.json({ error: 'invalid_audience' }, { status: 400 })
    }
    // Addresses picked by hand from a list: only a narrowing of that list. The server still
    // selects by the list's rules, so a picked address that is not (or no longer) eligible is
    // left out and counted, never sent to. More than the limit is refused, never cut down.
    const requestedEmails = body.audience?.emails
    if (requestedEmails !== undefined && (!requestedList || !Array.isArray(requestedEmails)
      || requestedEmails.some((email) => typeof email !== 'string' || email.length > 320))) {
      return NextResponse.json({ error: 'invalid_audience' }, { status: 400 })
    }
    const pickedEmails = Array.isArray(requestedEmails)
      ? [...new Set((requestedEmails as string[]).map((email) => email.trim().toLowerCase()).filter(Boolean))]
      : null
    if (pickedEmails && pickedEmails.length === 0) return NextResponse.json({ error: 'no_recipients' }, { status: 400 })
    if (pickedEmails && pickedEmails.length > MAX_RECIPIENTS) {
      return NextResponse.json({ error: 'too_many_recipients', max: MAX_RECIPIENTS, selected: pickedEmails.length }, { status: 400 })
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
    if (recipients.length === 0) return NextResponse.json({ error: 'no_recipients', ...(pickedEmails ? { notEligible } : {}) }, { status: 400 })
    if (recipients.length > MAX_RECIPIENTS)
      return NextResponse.json({ error: 'too_many_recipients', max: MAX_RECIPIENTS, eligible: audienceCount?.eligible ?? recipients.length }, { status: 400 })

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
    if (tooLarge) return NextResponse.json({ error: 'rendered_too_large', max: MAIL_LIMITS.renderedHtmlBytes }, { status: 400 })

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
    const result = await executeCampaign(attempt, {
      draft: draftRef, scenario: 'marketing', access: 'marketing_email', channels: ['email'], jobs,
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
    })
    return NextResponse.json(result.body, { status: result.status })
  } catch {
    logApiError('mail_campaign_broadcast_failed')
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}




