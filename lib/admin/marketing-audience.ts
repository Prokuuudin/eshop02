import 'server-only'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { MARKETING_SUPPRESSION_PREFIX, NEWSLETTER_SUBSCRIBER_PREFIX } from '@/lib/marketing-suppression'
import { NEWSLETTER_PENDING_PREFIX } from '@/lib/newsletter-store'
import { getBroadcastAudienceCounts, type BroadcastAudienceCount, type BroadcastAudienceKey } from '@/lib/admin/broadcast-audience'

/**
 * Aggregate counts of the promotional email audience for the admin, by unique normalized
 * address. They follow the server's selection rules, not a separate definition:
 * - promo email (admin/mailings notification scenario, promo_email filter): active customer accounts
 *   (customer role, onboarding finished, no synthetic address) with marketing consent, a valid
 *   address and no opt-out;
 * - broadcast (api/admin/broadcast): every audience counted by lib/admin/broadcast-audience.ts,
 *   the same query the send selects its recipients with.
 * Overlapping groups are never added up. Counts only.
 */
export type MarketingAudienceSummary = {
  /** Unique addresses with a marketing basis and no opt-out (= audience «all subscribers»). */
  reachableTotal: number
  /** Customer accounts with consent (and no opt-out): promo email recipients. */
  accountsWithConsent: number
  /** Confirmed newsletter sign-ups without an opt-out. */
  subscribers: number
  /** …of which have no customer account at all (= audience «subscribers without account»). */
  subscribersWithoutAccount: number
  /** Unconfirmed double opt-in requests that have not expired. Never in the audience. */
  pendingConfirmations: number
  /** Addresses with consent or a sign-up that are excluded by an opt-out. */
  excludedByOptOut: number
  /** The whole opt-out list by source. */
  optOuts: { admin: number; selfService: number; erasure: number }
  /** Every broadcast audience: its addresses and how many the broadcast may send to. */
  audiences: Record<BroadcastAudienceKey, BroadcastAudienceCount>
}

const VALID_EMAIL = '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'

type Row = Record<'accountsWithConsent' | 'subscribers' | 'pendingConfirmations' | 'optOutAdmin' | 'optOutSelf' | 'optOutErasure', bigint>

export async function getMarketingAudienceSummary(now: Date = new Date()): Promise<MarketingAudienceSummary> {
  const nowIso = now.toISOString()
  const [audiences, [row]] = await Promise.all([
    getBroadcastAudienceCounts(),
    prisma.$queryRaw<Row[]>(Prisma.sql`
    WITH optout AS (
      SELECT substr(key, length(${MARKETING_SUPPRESSION_PREFIX}) + 1) AS email,
        coalesce(value->>'source', 'self_service') AS source
      FROM "KeyValueSetting" WHERE key LIKE ${`${MARKETING_SUPPRESSION_PREFIX}%`}
    ), subs AS (
      SELECT substr(key, length(${NEWSLETTER_SUBSCRIBER_PREFIX}) + 1) AS email
      FROM "KeyValueSetting" WHERE key LIKE ${`${NEWSLETTER_SUBSCRIBER_PREFIX}%`}
    ), promo AS (
      SELECT DISTINCT lower(btrim(email)) AS email FROM "User"
      WHERE "platformRole" = 'customer' AND NOT "mustChangePassword" AND "marketingConsent"
        AND email !~* '@client\\.local$' AND email !~* '@deleted\\.invalid$'
        AND btrim(email) ~ ${VALID_EMAIL}
    )
    SELECT
      (SELECT count(*) FROM promo WHERE email NOT IN (SELECT email FROM optout))::bigint AS "accountsWithConsent",
      (SELECT count(*) FROM subs WHERE email NOT IN (SELECT email FROM optout))::bigint AS "subscribers",
      (SELECT count(*) FROM "KeyValueSetting" WHERE key LIKE ${`${NEWSLETTER_PENDING_PREFIX}%`} AND value->>'expiresAt' > ${nowIso})::bigint AS "pendingConfirmations",
      (SELECT count(*) FROM optout WHERE source = 'admin')::bigint AS "optOutAdmin",
      (SELECT count(*) FROM optout WHERE source = 'erasure')::bigint AS "optOutErasure",
      (SELECT count(*) FROM optout WHERE source NOT IN ('admin', 'erasure'))::bigint AS "optOutSelf"
  `),
  ])
  const n = (value: bigint | undefined) => Number(value ?? 0)
  return {
    reachableTotal: audiences.marketing_all.eligible,
    accountsWithConsent: n(row?.accountsWithConsent),
    subscribers: n(row?.subscribers),
    subscribersWithoutAccount: audiences.subscribers_no_account.eligible,
    pendingConfirmations: n(row?.pendingConfirmations),
    excludedByOptOut: audiences.marketing_all.optedOut,
    optOuts: { admin: n(row?.optOutAdmin), selfService: n(row?.optOutSelf), erasure: n(row?.optOutErasure) },
    audiences,
  }
}
