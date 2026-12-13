import 'server-only'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { CUSTOMER_SEGMENTS, customerSegmentCtes, type CustomerSegment } from '@/lib/admin/customer-segments'
import { MARKETING_SUPPRESSION_PREFIX, NEWSLETTER_SUBSCRIBER_PREFIX } from '@/lib/marketing-suppression'

/**
 * Who a broadcast (api/admin/broadcast) goes to. One definition for both the recipients and the
 * admin counters, so the number shown before sending is the number selected when sending.
 *
 * Every address is taken once (normalized: trimmed, lower case) and goes through, in order:
 * 1. the audience: a customer segment (order addresses, nopCommerce history included), all
 *    addresses with a marketing basis, or confirmed newsletter subscribers without an account;
 * 2. a marketing basis: a customer account with marketing consent, or a confirmed newsletter
 *    sign-up (an unconfirmed double opt-in request is not one);
 * 3. no opt-out of any source (own unsubscribe, admin block, erasure);
 * 4. a deliverable address (valid form, not a placeholder of the shop).
 * The broadcast limit (500) applies to what is left. The send still re-checks consent and the
 * opt-out right before SMTP (sendMarketingEmail).
 */
export const BROADCAST_LISTS = ['marketing_all', 'subscribers_no_account'] as const
export type BroadcastList = (typeof BROADCAST_LISTS)[number]
/**
 * `emails` narrows a list to addresses the admin picked by hand: the same rules still decide who
 * is eligible, a picked address outside the list's eligible recipients is simply not selected.
 */
export type BroadcastAudience = { segment?: CustomerSegment } | { list: BroadcastList; emails?: string[] }
export type BroadcastAudienceKey = 'all' | CustomerSegment | BroadcastList
export const BROADCAST_AUDIENCE_KEYS: readonly BroadcastAudienceKey[] = ['all', ...CUSTOMER_SEGMENTS, ...BROADCAST_LISTS]

export type BroadcastRecipient = { email: string; firstName: string; lastName: string; hasAccount: boolean }
/** Addresses of the audience, and where they dropped out. eligible = what the broadcast may send to. */
export type BroadcastAudienceCount = { candidates: number; noBasis: number; optedOut: number; undeliverable: number; eligible: number }

const VALID_EMAIL = '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'

export function broadcastAudienceKey(audience: BroadcastAudience): BroadcastAudienceKey {
  return 'list' in audience ? audience.list : (audience.segment ?? 'all')
}

/** Every address that is in some audience, once, with the facts the rules need. */
const universe = Prisma.sql`
  WITH ${customerSegmentCtes},
  order_customers AS (
    SELECT DISTINCT ON (lower(btrim(email))) lower(btrim(email)) AS address, "firstName", "lastName", segment
    FROM customers ORDER BY lower(btrim(email)), "lastOrderDate" DESC
  ), accounts AS (
    -- Consent counts as the send-time check reads it (lib/marketing-suppression.ts): an account
    -- whose stored address equals the normalized one, case-insensitively.
    SELECT lower(btrim(email)) AS address, bool_or("marketingConsent" AND email = btrim(email)) AS consent,
      (array_agg(name ORDER BY "marketingConsent" DESC, "createdAt" DESC))[1] AS name
    FROM "User" GROUP BY lower(btrim(email))
  ), subs AS (
    SELECT substr(key, length(${NEWSLETTER_SUBSCRIBER_PREFIX}) + 1) AS address
    FROM "KeyValueSetting" WHERE key LIKE ${`${NEWSLETTER_SUBSCRIBER_PREFIX}%`}
  ), optout AS (
    -- Normalized here even though writers already do: an opt-out is never missed over case.
    SELECT DISTINCT lower(btrim(substr(key, length(${MARKETING_SUPPRESSION_PREFIX}) + 1))) AS address
    FROM "KeyValueSetting" WHERE key LIKE ${`${MARKETING_SUPPRESSION_PREFIX}%`}
  ), addresses AS (
    SELECT address FROM order_customers
    UNION SELECT address FROM accounts WHERE consent
    UNION SELECT address FROM subs
  ), universe AS (
    SELECT x.address,
      coalesce(oc."firstName", nullif(split_part(btrim(a.name), ' ', 1), ''), '') AS "firstName",
      coalesce(oc."lastName", nullif(btrim(substr(btrim(a.name), length(split_part(btrim(a.name), ' ', 1)) + 1)), ''), '') AS "lastName",
      oc.address IS NOT NULL AS in_orders, oc.segment,
      a.address IS NOT NULL AS has_account,
      coalesce(a.consent, false) OR s.address IS NOT NULL AS has_basis,
      s.address IS NOT NULL AS has_subscription,
      o.address IS NOT NULL AS opted_out,
      (x.address ~ ${VALID_EMAIL} AND x.address !~ '@client\\.local$' AND x.address !~ '@deleted\\.invalid$') AS deliverable
    FROM addresses x
    LEFT JOIN order_customers oc ON oc.address = x.address
    LEFT JOIN accounts a ON a.address = x.address
    LEFT JOIN subs s ON s.address = x.address
    LEFT JOIN optout o ON o.address = x.address
  )`

const eligible = Prisma.sql`(has_basis AND NOT opted_out AND deliverable)`

function memberOf(key: BroadcastAudienceKey): Prisma.Sql {
  switch (key) {
    case 'all': return Prisma.sql`in_orders`
    case 'marketing_all': return Prisma.sql`has_basis`
    case 'subscribers_no_account': return Prisma.sql`(has_subscription AND NOT has_account)`
    default: return Prisma.sql`(in_orders AND segment = ${key})`
  }
}

/** The audience's eligible recipients, by address, at most `limit` (ask for 501 to detect > 500). */
export async function getBroadcastRecipients(audience: BroadcastAudience, limit: number, db: Pick<typeof prisma, '$queryRaw'> = prisma): Promise<BroadcastRecipient[]> {
  const picked = 'list' in audience && audience.emails ? [...new Set(audience.emails.map((e) => e.trim().toLowerCase()))] : null
  if (picked && picked.length === 0) return []
  const pickedOnly = picked ? Prisma.sql`AND address IN (${Prisma.join(picked)})` : Prisma.empty
  const rows = await db.$queryRaw<Array<{ address: string; firstName: string; lastName: string; has_account: boolean }>>(Prisma.sql`${universe}
    SELECT address, "firstName", "lastName", has_account FROM universe
    WHERE ${memberOf(broadcastAudienceKey(audience))} AND ${eligible} ${pickedOnly}
    ORDER BY address LIMIT ${limit}`)
  return rows.map((row) => ({ email: row.address, firstName: row.firstName, lastName: row.lastName, hasAccount: row.has_account }))
}

type CountRow = Record<string, bigint>

/**
 * Counts for every audience in one read. A step counts the addresses that dropped out there
 * (no basis, then opt-out, then undeliverable), so candidates = noBasis + optedOut + undeliverable + eligible.
 */
export async function getBroadcastAudienceCounts(): Promise<Record<BroadcastAudienceKey, BroadcastAudienceCount>> {
  const columns = BROADCAST_AUDIENCE_KEYS.map((key) => {
    const member = memberOf(key)
    return Prisma.sql`
      count(*) FILTER (WHERE ${member})::bigint AS ${Prisma.raw(`"${key}:candidates"`)},
      count(*) FILTER (WHERE ${member} AND NOT has_basis)::bigint AS ${Prisma.raw(`"${key}:noBasis"`)},
      count(*) FILTER (WHERE ${member} AND has_basis AND opted_out)::bigint AS ${Prisma.raw(`"${key}:optedOut"`)},
      count(*) FILTER (WHERE ${member} AND has_basis AND NOT opted_out AND NOT deliverable)::bigint AS ${Prisma.raw(`"${key}:undeliverable"`)},
      count(*) FILTER (WHERE ${member} AND ${eligible})::bigint AS ${Prisma.raw(`"${key}:eligible"`)}`
  })
  const [row] = await prisma.$queryRaw<CountRow[]>(Prisma.sql`${universe}
    SELECT ${Prisma.join(columns, ',')} FROM universe`)
  const n = (key: string) => Number(row?.[key] ?? 0)
  return Object.fromEntries(BROADCAST_AUDIENCE_KEYS.map((key) => [key, {
    candidates: n(`${key}:candidates`),
    noBasis: n(`${key}:noBasis`),
    optedOut: n(`${key}:optedOut`),
    undeliverable: n(`${key}:undeliverable`),
    eligible: n(`${key}:eligible`),
  }])) as Record<BroadcastAudienceKey, BroadcastAudienceCount>
}

/** Counts of one audience (for the send's audit), by the same rules. */
export async function getBroadcastAudienceCount(audience: BroadcastAudience): Promise<BroadcastAudienceCount> {
  return (await getBroadcastAudienceCounts())[broadcastAudienceKey(audience)]
}

/** Reuses the broadcast list rules and joins by subscription instance, never by a saved email. */
export async function getScheduledSubscriptions(
  db: Pick<typeof prisma, '$queryRaw'>,
  selection: { ids: string[] } | { after?: string; search: string; take: number },
): Promise<{ id: string; address: string }[]> {
  const filter = 'ids' in selection
    ? Prisma.sql`AND k."subscriptionInstanceId" = ANY(${selection.ids}::uuid[])`
    : Prisma.sql`AND k."subscriptionInstanceId" > ${selection.after ?? '00000000-0000-0000-0000-000000000000'}::uuid
        AND strpos(u.address, ${selection.search.toLowerCase()}) > 0`
  return db.$queryRaw(Prisma.sql`${universe}
    SELECT k."subscriptionInstanceId"::text AS id, u.address
    FROM universe u
    JOIN "KeyValueSetting" k ON k.key = ${NEWSLETTER_SUBSCRIBER_PREFIX} || u.address
    WHERE k."subscriptionInstanceId" IS NOT NULL AND ${memberOf('subscribers_no_account')} AND ${eligible}
      ${filter}
    ORDER BY k."subscriptionInstanceId" LIMIT ${'ids' in selection ? selection.ids.length : selection.take}`)
}
