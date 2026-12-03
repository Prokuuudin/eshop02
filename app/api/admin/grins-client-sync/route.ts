import { NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission } from '@/lib/server-auth'
import { ACTION_CATEGORIES } from '@/lib/sync/grins-clients/plan'
import {
  CONFLICTS_KEY, STATE_KEY, parseConflicts, parseState, type ConflictEntry, type RunRecord,
} from '@/lib/sync/grins-clients/state'

export const runtime = 'nodejs'

export type GrinsClientSyncStatus = {
  lastRun: RunRecord | null
  lastSuccess: RunRecord | null
  history: RunRecord[]
  conflicts: ConflictEntry[]
  conflictsUpdatedAt: string | null
}

const ORDER = new Map<string, number>(ACTION_CATEGORIES.map((c, i) => [c, i]))

/** Read-only status of the daily GrinS client sync for the client database page. */
export async function GET(): Promise<Response> {
  const actor = await requireAdminPermission('customers.read')
  if (actor instanceof NextResponse) return actor
  try {
    const rows = await prisma.keyValueSetting.findMany({ where: { key: { in: [STATE_KEY, CONFLICTS_KEY] } } })
    const value = (key: string) => rows.find(r => r.key === key)?.value ?? null
    const state = parseState(value(STATE_KEY))
    const registry = parseConflicts(value(CONFLICTS_KEY))
    const conflicts = Object.values(registry?.items ?? {}).sort((a, b) =>
      (ORDER.get(a.category) ?? 99) - (ORDER.get(b.category) ?? 99) || Number(a.card) - Number(b.card))
    const body: GrinsClientSyncStatus = {
      lastRun: state.lastRun ?? null,
      lastSuccess: state.lastSuccess ?? null,
      history: state.history.slice(0, 10),
      conflicts,
      conflictsUpdatedAt: registry?.updatedAt ?? null,
    }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    logApiError('/api/admin/grins-client-sync', error)
    return NextResponse.json({ error: 'status_unavailable' }, { status: 503 })
  }
}
