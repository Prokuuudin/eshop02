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
import type { ServerUser } from '@/lib/server-auth'

const keyFor = (email: string) => `${NEWSLETTER_SUBSCRIBER_PREFIX}${normalizeMarketingEmail(email)}`
const developmentUnsubSecret = crypto.randomBytes(32).toString('hex')

export async function subscribeToNewsletter(email: string): Promise<void> {
  const value = { email: email.toLowerCase(), consentAt: new Date().toISOString() }
  await prisma.keyValueSetting.upsert({
    where: { key: keyFor(email) },
    create: { key: keyFor(email), value: value as unknown as Prisma.InputJsonValue },
    update: { value: value as unknown as Prisma.InputJsonValue },
  })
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
  await prisma.keyValueSetting.deleteMany({ where: { key: keyFor(lower) } })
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

/** Version of the optional consent text shown at activation and in the account (audit evidence). */
export const MARKETING_CONSENT_TEXT_VERSION = '2026-12-03'
export type MarketingConsentSource = 'activation' | 'account'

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
