import 'server-only'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { MARKETING_SUPPRESSION_PREFIX, NEWSLETTER_SUBSCRIBER_PREFIX } from '@/lib/marketing-suppression'
import { NEWSLETTER_PENDING_PREFIX } from '@/lib/newsletter-store'

/**
 * Aggregate counts of the promotional email audience for the admin, by unique normalized
 * address. They follow the server's selection rules, not a separate definition:
 * - promo email (admin/notifications/send, promo_email filter): active customer accounts
 *   (customer role, onboarding finished, no synthetic address) with marketing consent, a valid
 *   address and no opt-out;
 * - segment broadcast (api/admin/broadcast, «Все клиенты»): order addresses with an account with
 *   consent or a confirmed newsletter sign-up for the address, and no opt-out.
 * Overlapping groups are never added up: the total is the union of both (who has a valid basis,
 * independent of the broadcast's 500-recipient limit, which is reported separately). Counts only.
 */
export type MarketingAudienceSummary = {
  /** Unique addresses that at least one tool can send promotional email to. */
  reachableTotal: number
  /** Customer accounts with consent (and no opt-out): promo email recipients. */
  accountsWithConsent: number
  /** Consented, not opted-out addresses among the segment «Все клиенты» (order addresses). */
  broadcastAll: number
  /**
   * All addresses of the segment «Все клиенты», with or without consent. The broadcast takes at
   * most 500 of them before it checks consent, so above 500 it cannot be sent to «Все клиенты».
   */
  broadcastSegmentSize: number
  /** Confirmed newsletter sign-ups without an opt-out. */
  subscribers: number
  /** …of which have no customer account at all. */
  subscribersWithoutAccount: number
  /** …of which no tool reaches today (no account with consent, no order address). */
  subscribersUnreached: number
  /** Unconfirmed double opt-in requests that have not expired. Never in the audience. */
  pendingConfirmations: number
  /** Addresses with consent or a sign-up that are excluded by an opt-out. */
  excludedByOptOut: number
  /** The whole opt-out list by source. */
  optOuts: { admin: number; selfService: number; erasure: number }
}

const VALID_EMAIL = '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'

type Row = Record<keyof Omit<MarketingAudienceSummary, 'optOuts'> | 'optOutAdmin' | 'optOutSelf' | 'optOutErasure', bigint>

export async function getMarketingAudienceSummary(now: Date = new Date()): Promise<MarketingAudienceSummary> {
  const nowIso = now.toISOString()
  const [row] = await prisma.$queryRaw<Row[]>(Prisma.sql`
    WITH optout AS (
      SELECT substr(key, length(${MARKETING_SUPPRESSION_PREFIX}) + 1) AS email,
        coalesce(value->>'source', 'self_service') AS source
      FROM "KeyValueSetting" WHERE key LIKE ${`${MARKETING_SUPPRESSION_PREFIX}%`}
    ), subs AS (
      SELECT substr(key, length(${NEWSLETTER_SUBSCRIBER_PREFIX}) + 1) AS email
      FROM "KeyValueSetting" WHERE key LIKE ${`${NEWSLETTER_SUBSCRIBER_PREFIX}%`}
    ), all_users AS (
      SELECT DISTINCT lower(btrim(email)) AS email FROM "User"
    ), consent_any AS (
      SELECT DISTINCT lower(btrim(email)) AS email FROM "User" WHERE "marketingConsent"
    ), promo AS (
      SELECT DISTINCT lower(btrim(email)) AS email FROM "User"
      WHERE "platformRole" = 'customer' AND NOT "mustChangePassword" AND "marketingConsent"
        AND email !~* '@client\\.local$' AND email !~* '@deleted\\.invalid$'
        AND btrim(email) ~ ${VALID_EMAIL}
    ), order_emails AS (
      SELECT DISTINCT lower(trim(email)) AS email FROM "Order" WHERE trim(email) <> '' AND trim(email) ~ ${VALID_EMAIL}
    ), broadcast AS (
      SELECT o.email FROM order_emails o
      WHERE o.email IN (SELECT email FROM consent_any) OR o.email IN (SELECT email FROM subs)
    ), reachable AS (
      SELECT email FROM promo UNION SELECT email FROM broadcast
    )
    SELECT
      (SELECT count(*) FROM reachable WHERE email NOT IN (SELECT email FROM optout))::bigint AS "reachableTotal",
      (SELECT count(*) FROM promo WHERE email NOT IN (SELECT email FROM optout))::bigint AS "accountsWithConsent",
      (SELECT count(*) FROM broadcast WHERE email NOT IN (SELECT email FROM optout))::bigint AS "broadcastAll",
      (SELECT count(*) FROM order_emails)::bigint AS "broadcastSegmentSize",
      (SELECT count(*) FROM subs WHERE email NOT IN (SELECT email FROM optout))::bigint AS "subscribers",
      (SELECT count(*) FROM subs WHERE email NOT IN (SELECT email FROM optout) AND email NOT IN (SELECT email FROM all_users))::bigint AS "subscribersWithoutAccount",
      (SELECT count(*) FROM subs WHERE email NOT IN (SELECT email FROM optout) AND email NOT IN (SELECT email FROM reachable))::bigint AS "subscribersUnreached",
      (SELECT count(*) FROM "KeyValueSetting" WHERE key LIKE ${`${NEWSLETTER_PENDING_PREFIX}%`} AND value->>'expiresAt' > ${nowIso})::bigint AS "pendingConfirmations",
      (SELECT count(*) FROM (SELECT email FROM consent_any UNION SELECT email FROM subs) b WHERE b.email IN (SELECT email FROM optout))::bigint AS "excludedByOptOut",
      (SELECT count(*) FROM optout WHERE source = 'admin')::bigint AS "optOutAdmin",
      (SELECT count(*) FROM optout WHERE source = 'erasure')::bigint AS "optOutErasure",
      (SELECT count(*) FROM optout WHERE source NOT IN ('admin', 'erasure'))::bigint AS "optOutSelf"
  `)
  const n = (value: bigint | undefined) => Number(value ?? 0)
  return {
    reachableTotal: n(row?.reachableTotal),
    accountsWithConsent: n(row?.accountsWithConsent),
    broadcastAll: n(row?.broadcastAll),
    broadcastSegmentSize: n(row?.broadcastSegmentSize),
    subscribers: n(row?.subscribers),
    subscribersWithoutAccount: n(row?.subscribersWithoutAccount),
    subscribersUnreached: n(row?.subscribersUnreached),
    pendingConfirmations: n(row?.pendingConfirmations),
    excludedByOptOut: n(row?.excludedByOptOut),
    optOuts: { admin: n(row?.optOutAdmin), selfService: n(row?.optOutSelf), erasure: n(row?.optOutErasure) },
  }
}
