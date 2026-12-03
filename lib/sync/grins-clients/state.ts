// Run status and the administrator's conflict list of the GrinS client sync, kept in two
// KeyValueSetting rows (no schema change). Pure helpers; persistence lives in db.ts.
// Neither document holds personal data: card numbers, internal user ids, counts and reasons only.
import type { ActionCategory, ClientPlan } from './plan'
import { ACTION_CATEGORIES } from './plan'

export const STATE_KEY = 'grins-client-sync:state:v1'
export const CONFLICTS_KEY = 'grins-client-sync:conflicts:v1'
export const HISTORY_LIMIT = 30

export type RunStatus = 'completed' | 'halted' | 'failed' | 'skipped'

export interface RunCounts {
  created: number
  phoneFilled: number
  nameFixed: number
  conflictsOpen: number
  conflictsNew: number
  conflictsResolved: number
  info: Record<string, number>
  skipped: Record<string, number>
}

export interface RunRecord {
  startedAt: string
  finishedAt: string
  status: RunStatus
  dryRun?: boolean
  reason?: string
  sourceRunId?: string
  sourceSha256?: string
  sourceGeneratedAt?: string
  grinsRows?: number
  planChecksum?: string
  counts?: RunCounts
  /** Internal user ids changed by a completed run (audit and an exact rollback; no personal data). */
  changes?: { created: string[]; phoneFilled: string[]; nameFixed: string[] }
}

export interface ClientSyncState {
  version: 1
  lastRun?: RunRecord
  lastSuccess?: RunRecord
  history: RunRecord[]
}

export interface ConflictEntry {
  category: ActionCategory
  card: string
  proUserId?: string
  note: string
  firstSeenAt: string
  lastSeenAt: string
}

export interface ConflictRegistry {
  version: 1
  updatedAt: string
  sourceRunId: string
  items: Record<string, ConflictEntry>
}

export const emptyState = (): ClientSyncState => ({ version: 1, history: [] })

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

/** Unknown or damaged documents are rejected (the run fails closed) rather than overwritten. */
export function parseState(value: unknown): ClientSyncState {
  if (value === null || value === undefined) return emptyState()
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.history)) throw new Error(`${STATE_KEY} is unreadable`)
  return value as unknown as ClientSyncState
}

export function parseConflicts(value: unknown): ConflictRegistry | null {
  if (value === null || value === undefined) return null
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.items)) throw new Error(`${CONFLICTS_KEY} is unreadable`)
  return value as unknown as ConflictRegistry
}

export function withRun(state: ClientSyncState, run: RunRecord): ClientSyncState {
  return {
    version: 1,
    lastRun: run,
    lastSuccess: run.status === 'completed' && !run.dryRun ? run : state.lastSuccess,
    history: [run, ...state.history].slice(0, HISTORY_LIMIT),
  }
}

const ACTION = new Set<string>(ACTION_CATEGORIES)

/**
 * The current plan's action items replace the list: one entry per category+card (repeated
 * GrinS rows collapse), firstSeenAt survives across runs, items that disappeared are resolved.
 */
export function mergeConflicts(previous: ConflictRegistry | null, plan: ClientPlan, sourceRunId: string, at: string):
  { registry: ConflictRegistry; opened: number; resolved: number } {
  const old = previous?.items ?? {}
  const items: Record<string, ConflictEntry> = {}
  for (const r of plan.review) {
    if (r.priority !== 'action' || !ACTION.has(r.category)) continue
    const key = `${r.category}:${r.card}`
    if (items[key]) continue
    items[key] = {
      category: r.category as ActionCategory, card: r.card, ...(r.proUserId && { proUserId: r.proUserId }), note: r.note,
      firstSeenAt: old[key]?.firstSeenAt ?? at, lastSeenAt: at,
    }
  }
  const opened = Object.keys(items).filter(k => !old[k]).length
  const resolved = Object.keys(old).filter(k => !items[k]).length
  return { registry: { version: 1, updatedAt: at, sourceRunId, items }, opened, resolved }
}

export function infoCounts(plan: ClientPlan): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of plan.review) if (r.priority === 'info') out[r.category] = (out[r.category] ?? 0) + 1
  return out
}
