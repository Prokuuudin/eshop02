import 'server-only'
import type { NextRequest } from 'next/server'
import { Prisma } from '@/generated/prisma/client'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import {
  getMarketingSuppressions,
  marketingSuppressionKey,
  normalizeMarketingEmail,
  NEWSLETTER_SUBSCRIBER_PREFIX,
} from '@/lib/marketing-suppression'
import { grantMarketingConsent, NEWSLETTER_PENDING_PREFIX } from '@/lib/newsletter-store'
import { isDeliverableEmail } from '@/lib/notification-eligibility'
import {
  declineMarketingOfferPrompts,
  marketingOfferKey,
  parseMarketingOfferRecord,
  type MarketingOfferRecord,
} from '@/lib/marketing-offer-record'
import type { ServerUser } from '@/lib/server-auth'

/**
 * "Subscribe to offers" prompts for signed-in customers without marketing consent: a modal
 * once, then (if it was closed without a decision) a banner at most every 7 days, until the
 * client subscribes or declines. The state is server-side (lib/marketing-offer-record.ts), so
 * it is the same on every device. It is read with the session check (/api/auth/me) and written
 * only when a prompt is shown or answered: no polling, no background work.
 *
 * Three things are never mixed: declining the prompts (this record), the client's own
 * unsubscribe (suppression `self_service`, or consent withdrawn in the account) and the
 * administrator's block (suppression `admin`). Only the client's explicit click grants consent,
 * for the verified address of their own account, through the same grantMarketingConsent as the
 * account switch. A prompt never lifts any opt-out.
 */

export type MarketingOfferKind = 'modal' | 'banner'

/** The banner is shown again at most once in this period while there is no decision. */
export const MARKETING_OFFER_BANNER_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000
/**
 * The first banner comes on a later visit than the modal. A visit ends after this much time;
 * within one tab the client also never gets a second prompt (components/MarketingOfferPrompt).
 */
export const MARKETING_OFFER_NEXT_VISIT_MS = 30 * 60 * 1000

export type MarketingOfferInputs = {
  /** Active customer account (not staff, not onboarding) with a real, deliverable address. */
  promptable: boolean
  marketingConsent: boolean
  /** Any opt-out entry: admin, self-service unsubscribe or erasure. */
  optedOut: boolean
  /** Confirmed footer/blog newsletter sign-up for the address. */
  subscribed: boolean
  /** Unconfirmed double opt-in request that has not expired yet. */
  pendingConfirmation: boolean
  /** Consent withdrawn in the account before this record existed (audit log). */
  withdrewEarlier: boolean
  record: MarketingOfferRecord
}

const since = (iso: string | undefined, now: Date) => (iso ? now.getTime() - Date.parse(iso) : Number.POSITIVE_INFINITY)

/** Pure decision, see the table in the PR description. */
export function decideMarketingOffer(input: MarketingOfferInputs, now: Date): MarketingOfferKind | null {
  if (!input.promptable) return null
  if (input.marketingConsent || input.optedOut || input.subscribed || input.pendingConfirmation) return null
  if (input.record.declinedAt || input.withdrewEarlier) return null
  if (!input.record.modalShownAt) return 'modal'
  if (since(input.record.modalShownAt, now) < MARKETING_OFFER_NEXT_VISIT_MS) return null
  if (since(input.record.bannerShownAt, now) < MARKETING_OFFER_BANNER_INTERVAL_MS) return null
  return 'banner'
}

type AccountFlags = { email: string; platformRole: string; mustChangePassword: boolean }

export function isPromptableAccount(account: AccountFlags): boolean {
  const email = normalizeMarketingEmail(account.email)
  return account.platformRole === 'customer'
    && !account.mustChangePassword
    && isDeliverableEmail(email)
    && !email.endsWith('@client.local')
    && !email.endsWith('@deleted.invalid')
}

type OfferSnapshot = { inputs: MarketingOfferInputs; rawRecord: Prisma.JsonValue | null }

async function readOfferSnapshot(userId: string, now: Date): Promise<OfferSnapshot | null> {
  const account = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, platformRole: true, mustChangePassword: true, marketingConsent: true },
  })
  if (!account) return null
  const address = normalizeMarketingEmail(account.email)
  const keys = {
    offer: marketingOfferKey(userId),
    optOut: marketingSuppressionKey(address),
    subscriber: `${NEWSLETTER_SUBSCRIBER_PREFIX}${address}`,
    pending: `${NEWSLETTER_PENDING_PREFIX}${address}`,
  }
  const rows = await prisma.keyValueSetting.findMany({ where: { key: { in: Object.values(keys) } }, select: { key: true, value: true } })
  const byKey = new Map(rows.map((row) => [row.key, row.value]))
  const pending = byKey.get(keys.pending) as { expiresAt?: unknown } | undefined
  const pendingExpires = typeof pending?.expiresAt === 'string' ? Date.parse(pending.expiresAt) : Number.NaN
  const rawRecord = byKey.get(keys.offer) ?? null
  const record = parseMarketingOfferRecord(rawRecord)
  const inputs: MarketingOfferInputs = {
    promptable: isPromptableAccount(account),
    marketingConsent: account.marketingConsent,
    optedOut: byKey.has(keys.optOut),
    subscribed: byKey.has(keys.subscriber),
    pendingConfirmation: byKey.has(keys.pending) && (!Number.isFinite(pendingExpires) || pendingExpires > now.getTime()),
    withdrewEarlier: false,
    record,
  }
  // Consent withdrawn in the account before the prompts existed: only the audit log knows.
  // Later withdrawals decline the prompts directly (withdrawMarketingConsent). Checked once,
  // before the first prompt; afterwards the record answers.
  if (!record.modalShownAt && !record.declinedAt && decideMarketingOffer(inputs, now) !== null) {
    const withdrawn = await prisma.auditLog.findFirst({
      where: { entityType: 'user', entityId: userId, action: 'marketing_consent.withdrawn' },
      select: { id: true },
    })
    inputs.withdrewEarlier = withdrawn !== null
  }
  return { inputs, rawRecord }
}

/** What to offer on this page load (null: nothing). Read-only. */
export async function getMarketingOfferKind(user: Pick<ServerUser, 'id' | 'platformRole' | 'mustChangePassword'>, now: Date = new Date()): Promise<MarketingOfferKind | null> {
  if (user.platformRole !== 'customer' || user.mustChangePassword) return null
  const snapshot = await readOfferSnapshot(user.id, now)
  return snapshot ? decideMarketingOffer(snapshot.inputs, now) : null
}

/**
 * Records that a prompt is about to be shown, before it is shown: closing the browser without
 * answering still counts, so the modal never comes back. The state is re-read and written only
 * if it has not changed in between (compare-and-set on the row), so of several tabs exactly one
 * gets to show the prompt.
 */
export async function claimMarketingOffer(userId: string, kind: MarketingOfferKind, now: Date = new Date()): Promise<boolean> {
  const snapshot = await readOfferSnapshot(userId, now)
  if (!snapshot || decideMarketingOffer(snapshot.inputs, now) !== kind) return false
  const key = marketingOfferKey(userId)
  const next = {
    ...snapshot.inputs.record,
    ...(kind === 'modal' ? { modalShownAt: now.toISOString() } : { bannerShownAt: now.toISOString() }),
  } as unknown as Prisma.InputJsonValue
  if (snapshot.rawRecord === null) {
    try {
      await prisma.keyValueSetting.create({ data: { key, value: next } })
      return true
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') return false
      throw error
    }
  }
  const { count } = await prisma.keyValueSetting.updateMany({
    where: { key, value: { equals: snapshot.rawRecord as Prisma.InputJsonValue } },
    data: { value: next },
  })
  return count === 1
}

export type MarketingOfferAcceptResult = 'subscribed' | 'already_subscribed' | 'blocked' | 'unavailable'

/**
 * The client clicked "subscribe" in a prompt. Re-checks the current state in a transaction
 * that holds the account row: a tab left open from before an unsubscribe or an administrator's
 * block cannot bring consent back (any opt-out answers `blocked`; only the account switch or the
 * email confirmation can lift the client's own unsubscribe). Idempotent.
 */
export async function acceptMarketingOffer(
  request: NextRequest,
  actor: ServerUser,
  kind: MarketingOfferKind,
): Promise<MarketingOfferAcceptResult> {
  return prisma.$transaction(async (tx: ExtendedTransactionClient) => {
    // FOR UPDATE: two tabs clicking at once grant (and audit) once; an unsubscribe that
    // runs meanwhile updates the account after this transaction and so withdraws it again.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.id} FOR UPDATE`
    const account = await tx.user.findUnique({
      where: { id: actor.id },
      select: { id: true, email: true, platformRole: true, mustChangePassword: true, marketingConsent: true },
    })
    if (!account || !isPromptableAccount(account)) return 'unavailable'
    const optOut = (await getMarketingSuppressions([account.email], tx)).get(normalizeMarketingEmail(account.email))
    if (optOut) return 'blocked'
    if (account.marketingConsent) return 'already_subscribed'
    // Declined or withdrawn meanwhile (another tab, the account switch): a prompt still open
    // from before must not bring consent back. The account switch remains available.
    const row = await tx.keyValueSetting.findUnique({ where: { key: marketingOfferKey(account.id) }, select: { value: true } })
    if (parseMarketingOfferRecord(row?.value).declinedAt) return 'blocked'
    await grantMarketingConsent(tx, { id: account.id, email: account.email }, { request, actor, source: kind })
    return 'subscribed'
  })
}

/** "No, thanks" / "Don't offer again": no more prompts. Consent and opt-outs stay as they are. */
export async function declineMarketingOffer(userId: string, kind: MarketingOfferKind): Promise<void> {
  await declineMarketingOfferPrompts(prisma, userId, kind)
}
