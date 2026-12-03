import crypto from 'node:crypto'
import type { NextRequest } from 'next/server'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  addMarketingSuppression,
  getMarketingSuppressions,
  isMarketingSuppressed,
  normalizeMarketingEmail,
  removeMarketingSuppression,
  NEWSLETTER_SUBSCRIBER_PREFIX,
  type MarketingSuppressionSource,
} from '@/lib/marketing-suppression'
import { appendServerAudit } from '@/lib/server-audit'
import { declineMarketingOfferPrompts } from '@/lib/marketing-offer-record'
import type { ServerUser } from '@/lib/server-auth'

const keyFor = (email: string) => `${NEWSLETTER_SUBSCRIBER_PREFIX}${normalizeMarketingEmail(email)}`
const developmentUnsubSecret = crypto.randomBytes(32).toString('hex')

/** Unconfirmed footer sign-ups: `newsletter:pending:<email>`. Never read as consent. */
export const NEWSLETTER_PENDING_PREFIX = 'newsletter:pending:'
/** How long the confirmation link in the email stays valid. */
export const NEWSLETTER_CONFIRM_TTL_MS = 48 * 60 * 60 * 1000

const pendingKeyFor = (email: string) => `${NEWSLETTER_PENDING_PREFIX}${normalizeMarketingEmail(email)}`
const hashSignupToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

/** Public sign-up forms that use the double opt-in (recorded as evidence with the sign-up). */
export const NEWSLETTER_SIGNUP_SOURCES = ['footer', 'blog'] as const
export type NewsletterSignupSource = typeof NEWSLETTER_SIGNUP_SOURCES[number]
/** Version of the public sign-up form text (consent evidence stored with the sign-up). */
export const NEWSLETTER_SIGNUP_TEXT_VERSION = '2026-12-03'

export function newsletterSignupSource(value: unknown): NewsletterSignupSource {
  return (NEWSLETTER_SIGNUP_SOURCES as readonly unknown[]).includes(value) ? value as NewsletterSignupSource : 'footer'
}

type PendingSignup = { email: string; tokenHash: string; requestedAt: string; expiresAt: string; source: NewsletterSignupSource; textVersion: string }

function readPendingSignup(value: unknown): PendingSignup | null {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  // Requests made before the source was recorded came from the footer form.
  return typeof v.email === 'string' && typeof v.tokenHash === 'string' && typeof v.requestedAt === 'string' && typeof v.expiresAt === 'string'
    ? {
      email: v.email, tokenHash: v.tokenHash, requestedAt: v.requestedAt, expiresAt: v.expiresAt,
      source: newsletterSignupSource(v.source),
      // The text the person saw when signing up (older requests: the version current then).
      textVersion: typeof v.textVersion === 'string' ? v.textVersion : NEWSLETTER_SIGNUP_TEXT_VERSION,
    }
    : null
}

export type NewsletterSignupRequest =
  | { status: 'confirmation_required'; token: string; expiresAt: Date }
  | { status: 'already_subscribed' | 'opted_out' }

/**
 * Step 1 of the footer double opt-in. Nothing is subscribed here: an unconfirmed request is
 * stored under its own prefix, which no consent check reads, together with the hash of a
 * one-time token. A new request replaces the previous one, so only the latest link works.
 * An address with an opt-out the client cannot lift (admin, erasure) gets no email.
 */
export async function requestNewsletterSignup(
  email: string,
  now: Date = new Date(),
  source: NewsletterSignupSource = 'footer',
): Promise<NewsletterSignupRequest> {
  const address = normalizeMarketingEmail(email)
  const [subscriber, suppressions] = await Promise.all([
    prisma.keyValueSetting.findUnique({ where: { key: keyFor(address) }, select: { key: true } }),
    getMarketingSuppressions([address]),
  ])
  const optOut = suppressions.get(address)
  if (optOut && !clientCanLiftSuppression(optOut.source)) return { status: 'opted_out' }
  if (subscriber && !optOut) return { status: 'already_subscribed' }
  const token = crypto.randomBytes(32).toString('hex')
  const expiresAt = new Date(now.getTime() + NEWSLETTER_CONFIRM_TTL_MS)
  const value: PendingSignup = { email: address, tokenHash: hashSignupToken(token), requestedAt: now.toISOString(), expiresAt: expiresAt.toISOString(), source, textVersion: NEWSLETTER_SIGNUP_TEXT_VERSION }
  const key = pendingKeyFor(address)
  await prisma.keyValueSetting.upsert({
    where: { key },
    create: { key, value: value as unknown as Prisma.InputJsonValue },
    update: { value: value as unknown as Prisma.InputJsonValue },
  })
  return { status: 'confirmation_required', token, expiresAt }
}

export type NewsletterLinkState = 'valid' | 'invalid' | 'expired'

async function readSignupLink(
  db: Pick<ExtendedTransactionClient, 'keyValueSetting'>,
  address: string,
  token: string,
  now: Date,
): Promise<{ state: NewsletterLinkState; pending: PendingSignup | null }> {
  const row = await db.keyValueSetting.findUnique({ where: { key: pendingKeyFor(address) }, select: { value: true } })
  // No request: never used or already used. Answering "already subscribed" here would let
  // anyone with an address and a made-up token find out whether that address is subscribed.
  if (!row) return { state: 'invalid', pending: null }
  const pending = readPendingSignup(row.value)
  const expected = Buffer.from(pending?.tokenHash ?? '')
  const got = Buffer.from(hashSignupToken(token))
  if (!pending || expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) return { state: 'invalid', pending: null }
  if (!(Date.parse(pending.expiresAt) > now.getTime())) return { state: 'expired', pending }
  return { state: 'valid', pending }
}

/** Read-only check for the confirmation page, before the person presses the button. */
export async function checkNewsletterSignupLink(email: string, token: string, now: Date = new Date()): Promise<NewsletterLinkState> {
  return (await readSignupLink(prisma, normalizeMarketingEmail(email), token, now)).state
}

export type NewsletterConfirmResult = 'confirmed' | 'invalid' | 'expired' | 'opted_out'

/**
 * Step 2: the person followed the link from the email and confirmed. The link is used up
 * (the pending row is deleted; of two concurrent confirmations only one wins). Following the
 * link proves control of the address, so an earlier self-service unsubscribe is lifted, as
 * when the client gives consent in the account; an admin or erasure opt-out always wins.
 */
export async function confirmNewsletterSignup(email: string, token: string, now: Date = new Date()): Promise<NewsletterConfirmResult> {
  const address = normalizeMarketingEmail(email)
  return prisma.$transaction(async (tx) => {
    const { state, pending } = await readSignupLink(tx, address, token, now)
    if (state === 'expired') {
      await tx.keyValueSetting.deleteMany({ where: { key: pendingKeyFor(address) } })
      return 'expired'
    }
    if (state !== 'valid') return state
    if (!pending) return 'invalid'
    const { count } = await tx.keyValueSetting.deleteMany({ where: { key: pendingKeyFor(address) } })
    if (count !== 1) return 'invalid'
    const optOut = (await getMarketingSuppressions([address], tx)).get(address)
    if (optOut && !clientCanLiftSuppression(optOut.source)) return 'opted_out'
    if (optOut) await removeMarketingSuppression(tx, address)
    const confirmedAt = now.toISOString()
    const value = {
      email: address, consentAt: confirmedAt, confirmedAt, requestedAt: pending.requestedAt, method: 'double_opt_in',
      source: pending.source, textVersion: pending.textVersion,
    }
    await tx.keyValueSetting.upsert({
      where: { key: keyFor(address) },
      create: { key: keyFor(address), value: value as unknown as Prisma.InputJsonValue },
      update: { value: value as unknown as Prisma.InputJsonValue },
    })
    return 'confirmed'
  })
}

/** Unconfirmed requests older than the link lifetime are removed (best effort, like gcRateLimitStore). */
export async function gcExpiredNewsletterSignups(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.keyValueSetting.deleteMany({
    where: { key: { startsWith: NEWSLETTER_PENDING_PREFIX }, updatedAt: { lt: new Date(now.getTime() - NEWSLETTER_CONFIRM_TTL_MS) } },
  })
  return count
}

/**
 * Records a marketing opt-out (GDPR Art. 7(3) / ePrivacy — withdrawal must be as
 * easy as consent). Removes any active newsletter subscription and adds the email
 * to the central suppression list (lib/marketing-suppression.ts) that every
 * marketing email and invitation honours. An existing entry (e.g. set by an
 * administrator with a reason) is kept unchanged.
 */
export async function unsubscribeFromMarketing(
  email: string,
  source: Extract<MarketingSuppressionSource, 'self_service' | 'erasure'> = 'self_service',
): Promise<void> {
  const lower = normalizeMarketingEmail(email)
  // An unconfirmed footer request goes too: it is never consent and holds the address.
  await prisma.keyValueSetting.deleteMany({ where: { key: { in: [keyFor(lower), pendingKeyFor(lower)] } } })
  await addMarketingSuppression(prisma, { email: lower, source })
  // The unsubscribe also withdraws the consent of every account with this address, so the
  // account switch and the admin preview show the same state as the suppression list.
  await prisma.user.updateMany({
    where: { email: { equals: lower, mode: 'insensitive' }, marketingConsent: true },
    data: { marketingConsent: false, marketingConsentAt: null },
  })
}

/**
 * Normalized addresses (of the given ones) that may receive a broadcast: a customer account
 * with marketing consent, or a newsletter sign-up. Opt-outs are checked separately.
 */
export async function getMarketingConsentedSet(emails: string[]): Promise<Set<string>> {
  const normalized = [...new Set(emails.map(normalizeMarketingEmail).filter(Boolean))]
  if (normalized.length === 0) return new Set()
  const [users, signups] = await Promise.all([
    prisma.user.findMany({
      where: { marketingConsent: true, OR: normalized.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })) },
      select: { email: true },
    }),
    prisma.keyValueSetting.findMany({ where: { key: { in: normalized.map(keyFor) } }, select: { key: true } }),
  ])
  return new Set([
    ...users.map((u) => normalizeMarketingEmail(u.email)),
    ...signups.map((row) => row.key.slice(NEWSLETTER_SUBSCRIBER_PREFIX.length)),
  ])
}

/**
 * Version of the consent texts (audit evidence): the optional checkbox at activation, the account
 * switch, and the subscribe prompts (modal, banner). Together with the source it names the text.
 */
export const MARKETING_CONSENT_TEXT_VERSION = '2026-12-03'
export type MarketingConsentSource = 'activation' | 'account' | 'modal' | 'banner'

/**
 * Only the client's own earlier unsubscribe can be lifted by the client giving consent
 * again. An administrator's block («Рассылки запрещены») and a GDPR erasure entry stay.
 */
export function clientCanLiftSuppression(source: MarketingSuppressionSource): boolean {
  return source === 'self_service'
}

export type MarketingConsentState = {
  consent: boolean
  /** Source of the opt-out entry for this address, if any. */
  optOut: MarketingSuppressionSource | null
}

/** What the account switch shows: consent counts only when no opt-out entry overrides it. */
export async function getMarketingConsentState(
  db: Pick<ExtendedTransactionClient, 'user' | 'keyValueSetting'>,
  userId: string,
): Promise<MarketingConsentState | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true, marketingConsent: true } })
  if (!user) return null
  const entry = (await getMarketingSuppressions([user.email], db)).get(normalizeMarketingEmail(user.email))
  return { consent: user.marketingConsent && !entry, optOut: entry?.source ?? null }
}

type ConsentAudit = { request: NextRequest; actor: ServerUser; source: MarketingConsentSource }

/**
 * Records the client's explicit consent (activation checkbox or account switch). Lifts only
 * a self-service opt-out. With an admin or erasure entry nothing is changed: the client
 * cannot lift it, and the account keeps showing (and the planner keeps using) "no consent".
 */
export async function grantMarketingConsent(
  tx: ExtendedTransactionClient,
  user: { id: string; email: string },
  audit: ConsentAudit,
): Promise<{ liftedOptOut: boolean; blockedBy: MarketingSuppressionSource | null }> {
  const entry = (await getMarketingSuppressions([user.email], tx)).get(normalizeMarketingEmail(user.email))
  if (entry && !clientCanLiftSuppression(entry.source)) return { liftedOptOut: false, blockedBy: entry.source }
  const liftedOptOut = entry !== undefined
  if (liftedOptOut) await removeMarketingSuppression(tx, user.email)
  await tx.user.update({ where: { id: user.id }, data: { marketingConsent: true, marketingConsentAt: new Date() } })
  await appendServerAudit(tx, audit.request, audit.actor, {
    action: 'marketing_consent.granted', entityType: 'user', entityId: user.id,
    after: { source: audit.source, textVersion: MARKETING_CONSENT_TEXT_VERSION, liftedOptOut },
  })
  return { liftedOptOut, blockedBy: null }
}

/**
 * Withdraws consent for the address: every account with it (case-insensitive, as the
 * unsubscribe link does) and a footer newsletter sign-up, so broadcasts stop too. Other
 * mailings (product news, invitations) are untouched: the full block is the unsubscribe
 * link or the admin switch.
 */
export async function withdrawMarketingConsent(
  tx: ExtendedTransactionClient,
  user: { id: string; email: string },
  audit: ConsentAudit,
): Promise<void> {
  const address = normalizeMarketingEmail(user.email)
  await tx.user.update({ where: { id: user.id }, data: { marketingConsent: false, marketingConsentAt: null } })
  const others = await tx.user.updateMany({
    where: { email: { equals: address, mode: 'insensitive' }, marketingConsent: true },
    data: { marketingConsent: false, marketingConsentAt: null },
  })
  const { count } = await tx.keyValueSetting.deleteMany({ where: { key: keyFor(address) } })
  // The client said no to marketing: the subscribe prompts must not come back, on any account
  // with this address (consent was withdrawn on all of them).
  const accounts = await tx.user.findMany({ where: { email: { equals: address, mode: 'insensitive' } }, select: { id: true } })
  for (const id of new Set([user.id, ...accounts.map((a) => a.id)])) await declineMarketingOfferPrompts(tx, id, 'account')
  await appendServerAudit(tx, audit.request, audit.actor, {
    action: 'marketing_consent.withdrawn', entityType: 'user', entityId: user.id,
    after: { source: audit.source, otherAccountsWithdrawn: others.count, newsletterSignupRemoved: count > 0 },
  })
}

export async function isMarketingOptedOut(email: string): Promise<boolean> {
  return isMarketingSuppressed(email)
}

/** Batched form of {@link isMarketingOptedOut} — one query for many emails instead of one per email. */
export async function getMarketingOptedOutSet(emails: string[]): Promise<Set<string>> {
  return new Set((await getMarketingSuppressions(emails)).keys())
}

// Forging this token only lets an attacker unsubscribe someone else (a fail-safe
// direction — they stop receiving marketing), so a server-side HMAC over the email
// is sufficient and needs no per-email storage. Production deliberately fails
// closed unless an independent NEWSLETTER_UNSUB_SECRET is provisioned.
function unsubSecret(): string {
  const secret = process.env.NEWSLETTER_UNSUB_SECRET?.trim()
  if (secret) return secret
  if (process.env.NODE_ENV === 'production') {
    throw new Error('NEWSLETTER_UNSUB_SECRET is required in production')
  }
  // Local/test convenience without a public deterministic fallback. Links made
  // with this ephemeral value intentionally stop working after a process restart.
  return developmentUnsubSecret
}

/** False only in production without NEWSLETTER_UNSUB_SECRET: unsubscribe links can be neither made nor checked. */
export function marketingUnsubAvailable(): boolean {
  try {
    unsubSecret()
    return true
  } catch {
    return false
  }
}

export function marketingUnsubToken(email: string): string {
  return crypto.createHmac('sha256', unsubSecret()).update(email.toLowerCase()).digest('hex').slice(0, 32)
}

export function verifyMarketingUnsubToken(email: string, token: string): boolean {
  const expected = Buffer.from(marketingUnsubToken(email))
  const got = Buffer.from(token)
  return expected.length === got.length && crypto.timingSafeEqual(expected, got)
}

export function marketingUnsubUrl(email: string, baseUrl: string): string {
  const lower = email.toLowerCase()
  return `${baseUrl}/api/newsletter/unsubscribe?email=${encodeURIComponent(lower)}&token=${marketingUnsubToken(lower)}`
}
