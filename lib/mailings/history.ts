import 'server-only'

import { Prisma, type MailSendStatus, type MailDeliveryChannel } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { campaignGroups } from './campaign'
import { mailingCapabilities } from './capabilities'
import { allowedDraftAccess } from './saved-mail'
import type { ServerUser } from '@/lib/server-auth'

export const historyAccess = (user: ServerUser): string[] => allowedDraftAccess(mailingCapabilities(user))
export const HISTORY_PAGE_SIZE = 25
export const DETAIL_RETENTION_MS = 180 * 24 * 60 * 60 * 1000

const summary = {
  id: true, name: true, subject: true, actorName: true, createdAt: true, finishedAt: true, scenario: true,
  channels: true, status: true, totals: true, heartbeatAt: true,
} as const

export async function listMailHistory(params: URLSearchParams, allowed: string[]) {
  const query = params.get('q')?.trim().slice(0, 100)
  const author = params.get('author')?.trim().slice(0, 100)
  const scenario = params.get('scenario')
  const channel = params.get('channel')
  const status = params.get('status')
  const from = parseDate(params.get('from'))
  const to = parseDate(params.get('to'))
  const cursor = params.get('cursor')
  const preceding = cursor ? await prisma.mailSend.findFirst({
    where: { id: cursor, kind: 'campaign', access: { in: allowed } }, select: { id: true, createdAt: true },
  }) : null
  const rows = await prisma.mailSend.findMany({
    where: {
      kind: 'campaign', access: { in: allowed },
      ...(scenario === 'marketing' || scenario === 'notification' ? { scenario } : {}),
      ...(status && ['running', 'finished', 'interrupted'].includes(status) ? { status: status as MailSendStatus } : {}),
      ...(channel === 'email' || channel === 'app' ? { channels: { has: channel as MailDeliveryChannel } } : {}),
      ...(author ? { actorName: { contains: author, mode: 'insensitive' } } : {}),
      ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
      AND: [
        ...(query ? [{ OR: ['name', 'subject', 'actorName'].map(field => ({ [field]: { contains: query, mode: 'insensitive' } })) }] : []),
        ...(preceding ? [{ OR: [{ createdAt: { lt: preceding.createdAt } }, { createdAt: preceding.createdAt, id: { lt: preceding.id } }] }] : []),
      ],
    },
    select: summary, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: HISTORY_PAGE_SIZE + 1,
  })
  return { rows: rows.slice(0, HISTORY_PAGE_SIZE), next: rows.length > HISTORY_PAGE_SIZE ? rows[HISTORY_PAGE_SIZE - 1].id : null }
}

function parseDate(value: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null
  const day = new Date(value)
  return Number.isNaN(day.valueOf()) ? null : day
}

type HistoricalEvent = { sequence: string; at: Date; action: string; adminName: string | null; after: unknown }
const LEGACY_COUNTS = ['sent', 'failed', 'skipped', 'candidates', 'recipients', 'notEligible', 'optedOut',
  'noConsent', 'selected', 'appDelivered', 'emailsPlanned', 'emailsSent', 'emailsFailed', 'ineligibleSkipped'] as const

/** Project only recorded fields from the former audit. Missing evidence stays absent. */
export async function listLegacyMailHistory(params: URLSearchParams, allowed: string[]) {
  const actions = [
    ...(allowed.includes('marketing_email') ? ['broadcast.prepared', 'broadcast.delivery_recorded'] : []),
    ...(allowed.includes('notify') ? ['notification.delivery_completed'] : []),
  ]
  if (!actions.length) return { rows: [], next: null }
  const cursor = params.get('cursor')
  const before = cursor && /^\d{1,18}$/u.test(cursor) ? BigInt(cursor) : null
  const search = params.get('q')?.trim().slice(0, 100)
  const author = params.get('author')?.trim().slice(0, 100)
  const from = parseDate(params.get('from'))
  const to = parseDate(params.get('to'))
  const events = await prisma.$queryRaw<HistoricalEvent[]>(Prisma.sql`
    WITH events AS (
      SELECT sequence, at, action, "adminName", "after",
        CASE WHEN action = 'broadcast.prepared' AND "requestId" IS NOT NULL THEN (
          SELECT later.action FROM "AuditLog" later
          WHERE later."requestId" = a."requestId" AND later.sequence > a.sequence
            AND later.action IN ('broadcast.prepared', 'broadcast.delivery_recorded')
          ORDER BY later.sequence LIMIT 1
        ) END AS next_action
      FROM "AuditLog" a
      WHERE action IN (${Prisma.join(actions)})
        ${before === null ? Prisma.empty : Prisma.sql`AND sequence < ${before}`}
    )
    SELECT sequence::text, at, action, "adminName", "after" FROM events
    WHERE (action <> 'broadcast.prepared' OR next_action IS DISTINCT FROM 'broadcast.delivery_recorded')
      ${search ? Prisma.sql`AND (strpos(lower(coalesce("after"->>'title','')), lower(${search})) > 0 OR strpos(lower(coalesce("adminName",'')), lower(${search})) > 0)` : Prisma.empty}
      ${author ? Prisma.sql`AND strpos(lower(coalesce("adminName",'')), lower(${author})) > 0` : Prisma.empty}
      ${from ? Prisma.sql`AND at >= ${from}` : Prisma.empty}
      ${to ? Prisma.sql`AND at < ${to}` : Prisma.empty}
    ORDER BY events.sequence DESC LIMIT ${HISTORY_PAGE_SIZE + 1}
  `)
  return {
    rows: events.slice(0, HISTORY_PAGE_SIZE).map(event => {
      const after = event.after && typeof event.after === 'object' ? event.after as Record<string, unknown> : {}
      return {
        id: event.sequence, createdAt: event.at, actorName: event.adminName, status: event.action === 'broadcast.prepared' ? 'unknown' : 'recorded',
        kind: event.action.startsWith('broadcast.') ? 'broadcast' : 'notification',
        name: typeof after.title === 'string' ? after.title : null,
        channel: ['app', 'email', 'both'].includes(String(after.channel)) ? after.channel as string : null,
        totals: Object.fromEntries(LEGACY_COUNTS.filter(key => typeof after[key] === 'number').map(key => [key, after[key]])),
      }
    }),
    next: events.length > HISTORY_PAGE_SIZE ? events[HISTORY_PAGE_SIZE - 1].sequence : null,
  }
}

export async function mailHistoryDetail(id: string, allowed: string[]) {
  const row = await prisma.mailSend.findFirst({
    where: { id, kind: 'campaign', access: { in: allowed } },
    select: {
      ...summary, snapshot: true, snapshotVersion: true,
      assets: { where: { purpose: 'attachment' }, select: { assetName: true, fileName: true, size: true } },
    },
  })
  if (!row || row.status !== 'running') return row
  const groups = await campaignGroups(prisma, id)
  const lock = await prisma.$queryRaw<{ held: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_locks
      WHERE locktype = 'advisory' AND classid = 602519 AND objsubid = 2 AND granted
        AND objid::bigint = (hashtext(${id})::bigint & 4294967295)) AS held`
  const fresh = row.heartbeatAt && Date.now() - row.heartbeatAt.valueOf() < 2 * 60 * 1000
  return {
    ...row, execution: lock[0]?.held && fresh ? 'active' : 'unconfirmed',
    totals: { ...(row.totals as Prisma.InputJsonObject | null), groups },
  }
}
