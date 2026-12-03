import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const h = vi.hoisted(() => ({
  rows: [] as Array<{ key: string; value: unknown }>,
  auth: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission: h.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: { keyValueSetting: { findMany: vi.fn(async () => h.rows) } },
}))

import { GET } from './route'

const run = (status: string, finishedAt: string) => ({ startedAt: finishedAt, finishedAt, status, counts: { created: 2 }, changes: { created: ['u1', 'u2'], phoneFilled: [], nameFixed: [] } })

beforeEach(() => {
  h.rows = []
  h.auth.mockReset()
  h.auth.mockResolvedValue({ id: 'admin' })
})

describe('GET /api/admin/grins-client-sync', () => {
  it('requires customers.read', async () => {
    h.auth.mockResolvedValue(NextResponse.json({ error: 'forbidden' }, { status: 403 }))
    const res = await GET()
    expect(res.status).toBe(403)
    expect(h.auth).toHaveBeenCalledWith('customers.read')
  })

  it('returns an empty status before the first run', async () => {
    const res = await GET()
    expect(await res.json()).toEqual({ lastRun: null, lastSuccess: null, history: [], conflicts: [], conflictsUpdatedAt: null })
  })

  it('returns the last runs and the conflicts ordered by category and card', async () => {
    const ok = run('completed', '2026-12-04T18:30:00.000Z')
    const halted = run('halted', '2026-12-05T18:30:00.000Z')
    h.rows = [
      { key: 'grins-client-sync:state:v1', value: { version: 1, lastRun: halted, lastSuccess: ok, history: [halted, ok] } },
      { key: 'grins-client-sync:conflicts:v1', value: { version: 1, updatedAt: ok.finishedAt, sourceRunId: 'r', items: {
        'DORMANT_EMAIL_ADD:5': { category: 'DORMANT_EMAIL_ADD', card: '5', note: '', firstSeenAt: ok.finishedAt, lastSeenAt: ok.finishedAt },
        'BLOCKED_IN_GRINS:12': { category: 'BLOCKED_IN_GRINS', card: '12', note: '', firstSeenAt: ok.finishedAt, lastSeenAt: ok.finishedAt },
        'BLOCKED_IN_GRINS:3': { category: 'BLOCKED_IN_GRINS', card: '3', note: '', firstSeenAt: ok.finishedAt, lastSeenAt: ok.finishedAt },
      } } },
    ]
    const body = await (await GET()).json()
    expect(body.lastRun.status).toBe('halted')
    expect(body.lastSuccess.status).toBe('completed')
    expect(body.lastSuccess.changes).toBeUndefined()
    expect(body.history[0].changes).toBeUndefined()
    expect(body.conflicts.map((c: { category: string; card: string }) => `${c.category}:${c.card}`))
      .toEqual(['BLOCKED_IN_GRINS:3', 'BLOCKED_IN_GRINS:12', 'DORMANT_EMAIL_ADD:5'])
  })

  it('fails closed on a damaged status document', async () => {
    h.rows = [{ key: 'grins-client-sync:state:v1', value: { version: 2 } }]
    expect((await GET()).status).toBe(503)
  })
})
