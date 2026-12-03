// One scheduled GrinS -> Hairshop Pro client sync run.
//
//   kill-switch -> FTPS read (newest complete pair) -> manifest contract + SHA + freshness ->
//   XML parse -> ONE transaction: advisory lock (parallel run = skipped), LOCK "User",
//   idempotency/ordering checks, current Pro state, plan, anomaly limits, writes, conflict list
//   and status -> COMMIT.
//
// Any halt or failure rolls the whole transaction back (no partial writes), is recorded in the
// status document and e-mailed to the operator. A dry run uses a READ ONLY transaction and
// writes nothing at all (no status, no e-mail). No invitation or other e-mail goes to customers.
import type { RunFilesSnapshot } from '../ftps-client'
import { applyPlan, loadProState, lockUsers, readKv, tryAdvisoryLock, writeKv, type SqlTx } from './db'
import { buildClientPlan } from './plan'
import { parseClientsXml, validateClientsManifest } from './source'
import {
  CONFLICTS_KEY, STATE_KEY, infoCounts, mergeConflicts, parseConflicts, parseState, withRun,
  type RunCounts, type RunRecord, type RunStatus,
} from './state'

export interface ClientSyncLimits {
  minRows: number
  maxRowDropRatio: number
  maxCreates: number
  maxPhoneFills: number
  maxNameFixes: number
  maxAgeHours: number
}

export const DEFAULT_LIMITS: ClientSyncLimits = {
  minRows: 10_000, maxRowDropRatio: 0.05, maxCreates: 50, maxPhoneFills: 100, maxNameFixes: 50, maxAgeHours: 36,
}

const LIMIT_ENV: Record<keyof ClientSyncLimits, string> = {
  minRows: 'GRINS_CLIENTS_MIN_ROWS',
  maxRowDropRatio: 'GRINS_CLIENTS_MAX_ROW_DROP_RATIO',
  maxCreates: 'GRINS_CLIENTS_MAX_CREATES',
  maxPhoneFills: 'GRINS_CLIENTS_MAX_PHONE_FILLS',
  maxNameFixes: 'GRINS_CLIENTS_MAX_NAME_FIXES',
  maxAgeHours: 'GRINS_CLIENTS_MAX_AGE_HOURS',
}

/** Defaults unless an operator override is set; an invalid override fails the run. */
export function readLimits(env: Record<string, string | undefined>): ClientSyncLimits {
  const out = { ...DEFAULT_LIMITS }
  for (const key of Object.keys(LIMIT_ENV) as Array<keyof ClientSyncLimits>) {
    const raw = env[LIMIT_ENV[key]]?.trim()
    if (!raw) continue
    const value = Number(raw)
    const ratio = key === 'maxRowDropRatio'
    if (!Number.isFinite(value) || value < 0 || (ratio ? value >= 1 : !Number.isInteger(value))) {
      throw new Error(`${LIMIT_ENV[key]} is invalid`)
    }
    out[key] = value
  }
  return out
}

export interface ClientSyncAlert {
  status: 'halted' | 'failed'
  reason: string
  at: Date
  sourceRunId?: string
}

export interface ClientSyncDeps {
  env: Record<string, string | undefined>
  readRunFiles: () => Promise<RunFilesSnapshot>
  /** Runs fn in one database transaction; readOnly = SET TRANSACTION READ ONLY first. */
  transaction: <T>(fn: (tx: SqlTx) => Promise<T>, options: { readOnly: boolean }) => Promise<T>
  /** Normalized e-mails erased under GDPR (marketing suppression module, read-only), same transaction. */
  loadErasureEmails: (tx: SqlTx) => Promise<ReadonlySet<string>>
  /** bcrypt hash of a random, never disclosed secret (created accounts activate via e-mail). */
  hashPassword: () => Promise<string>
  newId: () => string
  sendAlert: (alert: ClientSyncAlert) => Promise<'sent' | 'skipped' | 'failed'>
  now?: () => Date
}

export interface ClientSyncOutcome {
  status: RunStatus | 'disabled'
  exitCode: 0 | 1
  reason?: string
  run?: RunRecord
}

/** Stops the run on purpose (contract, freshness, anomaly): rolled back, recorded, e-mailed. */
export class ClientSyncHalt extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ClientSyncHalt'
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500)
const FUTURE_TOLERANCE_MS = 10 * 60_000

type TxResult =
  | { kind: 'locked' }
  | { kind: 'done'; run: RunRecord }

export async function runGrinsClientSync(deps: ClientSyncDeps, options: { dryRun?: boolean } = {}): Promise<ClientSyncOutcome> {
  const dryRun = options.dryRun === true
  if (!dryRun && deps.env.GRINS_CLIENTS_SYNC_ENABLED?.trim() !== 'true') return { status: 'disabled', exitCode: 0 }
  const now = deps.now ?? (() => new Date())
  const startedAt = now().toISOString()
  const source: Pick<RunRecord, 'sourceRunId' | 'sourceSha256' | 'sourceGeneratedAt' | 'grinsRows'> = {}
  try {
    const limits = readLimits(deps.env)
    const snapshot = await deps.readRunFiles()
    const { manifest, failures } = validateClientsManifest(snapshot.manifest.content, snapshot.selection, snapshot.xml.content)
    if (!manifest) throw new ClientSyncHalt(`source contract: ${failures.join('; ')}`)
    Object.assign(source, { sourceRunId: manifest.runId, sourceSha256: manifest.xmlSha256, sourceGeneratedAt: manifest.generatedAt })
    const ageMs = now().getTime() - Date.parse(manifest.generatedAt)
    if (ageMs > limits.maxAgeHours * 3_600_000) {
      throw new ClientSyncHalt(`newest client export is ${(ageMs / 3_600_000).toFixed(1)} h old (limit ${limits.maxAgeHours} h): is the GrinS client export running?`)
    }
    if (ageMs < -FUTURE_TOLERANCE_MS) throw new ClientSyncHalt('client export generatedAt is in the future')
    let rows
    try {
      rows = parseClientsXml(snapshot.xml.content)
    } catch (e) {
      throw new ClientSyncHalt(message(e))
    }
    source.grinsRows = rows.length
    if (rows.length !== manifest.clientCount) throw new ClientSyncHalt(`XML has ${rows.length} clients, manifest says ${manifest.clientCount}`)
    if (rows.length < limits.minRows) throw new ClientSyncHalt(`only ${rows.length} GrinS clients (minimum ${limits.minRows})`)
    const passwordHash = dryRun ? '' : await deps.hashPassword()

    const result = await deps.transaction<TxResult>(async (tx) => {
      if (!dryRun) {
        if (!(await tryAdvisoryLock(tx))) return { kind: 'locked' }
        await lockUsers(tx)
      }
      const state = parseState(await readKv(tx, STATE_KEY))
      const last = state.lastSuccess
      const finish = (status: RunStatus, extra: Partial<RunRecord>): RunRecord => ({
        startedAt, finishedAt: now().toISOString(), status, ...(dryRun && { dryRun: true }), ...source, ...extra,
      })
      if (last?.sourceRunId === manifest.runId) {
        const run = finish('skipped', { reason: 'this client export was already applied' })
        if (!dryRun) await writeKv(tx, STATE_KEY, withRun(state, run))
        return { kind: 'done', run }
      }
      if (last?.sourceRunId && manifest.runId < last.sourceRunId) {
        throw new ClientSyncHalt(`client export ${manifest.runId} is older than the last applied ${last.sourceRunId}`)
      }
      if (last?.grinsRows && rows.length < last.grinsRows * (1 - limits.maxRowDropRatio)) {
        throw new ClientSyncHalt(`GrinS clients dropped from ${last.grinsRows} to ${rows.length} (limit ${limits.maxRowDropRatio * 100}%)`)
      }
      const plan = buildClientPlan(rows, await loadProState(tx, await deps.loadErasureEmails(tx)))
      const over = [
        plan.creates.length > limits.maxCreates && `${plan.creates.length} new accounts (limit ${limits.maxCreates})`,
        plan.phoneFills.length > limits.maxPhoneFills && `${plan.phoneFills.length} phone fills (limit ${limits.maxPhoneFills})`,
        plan.nameFixes.length > limits.maxNameFixes && `${plan.nameFixes.length} name fixes (limit ${limits.maxNameFixes})`,
      ].filter(Boolean)
      if (over.length) throw new ClientSyncHalt(`unusual number of changes: ${over.join(', ')}; nothing applied`)
      const at = now().toISOString()
      const conflicts = mergeConflicts(parseConflicts(await readKv(tx, CONFLICTS_KEY)), plan, manifest.runId, at)
      const counts: RunCounts = {
        created: plan.creates.length, phoneFilled: plan.phoneFills.length, nameFixed: plan.nameFixes.length,
        conflictsOpen: Object.keys(conflicts.registry.items).length, conflictsNew: conflicts.opened, conflictsResolved: conflicts.resolved,
        info: infoCounts(plan), skipped: plan.skipped,
      }
      if (dryRun) return { kind: 'done', run: finish('completed', { planChecksum: plan.checksum, counts }) }
      const applied = await applyPlan(tx, plan, plan.creates.map(() => deps.newId()), passwordHash)
      const run = finish('completed', {
        planChecksum: plan.checksum,
        counts: { ...counts, created: applied.created.length, phoneFilled: applied.phoneFilled.length, nameFixed: applied.nameFixed.length },
        changes: applied,
      })
      await writeKv(tx, CONFLICTS_KEY, conflicts.registry)
      await writeKv(tx, STATE_KEY, withRun(state, run))
      return { kind: 'done', run }
    }, { readOnly: dryRun })

    if (result.kind === 'locked') return { status: 'skipped', exitCode: 0, reason: 'another client sync run holds the lock' }
    return { status: result.run.status, exitCode: 0, run: result.run, ...(result.run.reason && { reason: result.run.reason }) }
  } catch (error) {
    const status = error instanceof ClientSyncHalt ? 'halted' : 'failed'
    const reason = message(error)
    const run: RunRecord = { startedAt, finishedAt: now().toISOString(), status, reason, ...(dryRun && { dryRun: true }), ...source }
    if (!dryRun) {
      await recordFailure(deps, run)
      await deps.sendAlert({ status, reason, at: now(), ...(source.sourceRunId && { sourceRunId: source.sourceRunId }) })
    }
    return { status, exitCode: 1, reason, run }
  }
}

/** Best effort: the status page shows the halt. Skipped while another run holds the lock. */
async function recordFailure(deps: ClientSyncDeps, run: RunRecord): Promise<void> {
  try {
    await deps.transaction(async (tx) => {
      if (!(await tryAdvisoryLock(tx))) return
      const state = parseState(await readKv(tx, STATE_KEY))
      await writeKv(tx, STATE_KEY, withRun(state, run))
    }, { readOnly: false })
  } catch {
    // The database itself may be the failure; the e-mail and the exit code still report it.
  }
}
