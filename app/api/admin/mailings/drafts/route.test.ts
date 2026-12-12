import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const h = vi.hoisted(() => ({
  auth: 'ok' as 'ok' | 'unauthorized' | 'forbidden',
  caps: { canOpen: true, canMarketingEmail: true, canNotify: true },
  store: {
    listMailDrafts: vi.fn(),
    getMailDraft: vi.fn(),
    createMailDraft: vi.fn(),
    saveMailDraft: vi.fn(),
    renameMailDraft: vi.fn(),
    deleteMailDraft: vi.fn(),
    duplicateMailDraft: vi.fn(),
  },
}))

const ADMIN = { id: 'admin-1', email: 'admin@example.test', platformRole: 'admin' }

vi.mock('server-only', () => ({}))
vi.mock('@/lib/server-auth', () => ({
  requireAdminPermission: vi.fn(async (permission: string) => {
    expect(permission).toBe('marketing.manage')
    if (h.auth === 'unauthorized') return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    if (h.auth === 'forbidden') return NextResponse.json({ error: 'forbidden', permission }, { status: 403 })
    return ADMIN
  }),
}))
vi.mock('@/lib/mailings/capabilities', () => ({ mailingCapabilities: vi.fn(() => h.caps) }))
vi.mock('@/lib/mailings/draft-store', () => h.store)
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))

import { GET as list, POST as create } from './route'
import { DELETE as remove, GET as read, PATCH as rename, PUT as save } from './[id]/route'
import { POST as duplicate } from './[id]/duplicate/route'

const url = 'http://localhost/api/admin/mailings/drafts'
const req = (method: string, body?: unknown, path = url) => new NextRequest(path, {
  method,
  ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
})
const params = (id = 'cdraft1') => ({ params: Promise.resolve({ id }) })
const updatedAt = new Date('2026-12-11T12:00:00Z')

beforeEach(() => {
  vi.clearAllMocks()
  h.auth = 'ok'
  h.caps = { canOpen: true, canMarketingEmail: true, canNotify: true }
})

describe('authentication and permission', () => {
  it.each([['unauthorized', 401], ['forbidden', 403]] as const)('%s → %i on every route, store untouched', async (auth, status) => {
    h.auth = auth
    const responses = await Promise.all([
      list(),
      create(req('POST', { scenario: 'marketing', content: {} })),
      read(req('GET'), params()),
      save(req('PUT', { expectedRevision: 1, content: {} }), params()),
      rename(req('PATCH', { expectedRevision: 1, name: 'x' }), params()),
      remove(req('DELETE', { expectedRevision: 1 }), params()),
      duplicate(req('POST', {}), params()),
    ])
    expect(responses.map((res) => res.status)).toEqual(Array(7).fill(status))
    for (const fn of Object.values(h.store)) expect(fn).not.toHaveBeenCalled()
  })

  it('lists only the accesses the caller holds', async () => {
    h.store.listMailDrafts.mockResolvedValue([])
    h.caps = { canOpen: true, canMarketingEmail: true, canNotify: false }
    await list()
    expect(h.store.listMailDrafts).toHaveBeenLastCalledWith(['marketing_email'])
    h.caps = { canOpen: true, canMarketingEmail: true, canNotify: true }
    await list()
    expect(h.store.listMailDrafts).toHaveBeenLastCalledWith(['marketing_email', 'notify'])
  })

  it('refuses to create any draft without a send permission', async () => {
    h.caps = { canOpen: true, canMarketingEmail: false, canNotify: false }
    const res = await create(req('POST', { scenario: 'marketing', content: {} }))
    expect(res.status).toBe(403)
    expect(h.store.createMailDraft).not.toHaveBeenCalled()
  })

  it('passes the allowed accesses to reads and writes', async () => {
    h.caps = { canOpen: true, canMarketingEmail: true, canNotify: false }
    h.store.getMailDraft.mockResolvedValue(null)
    await read(req('GET'), params('cdraft1'))
    expect(h.store.getMailDraft).toHaveBeenCalledWith('cdraft1', ['marketing_email'])
  })
})

describe('POST /drafts', () => {
  it('creates with an empty name by default and answers 201', async () => {
    h.store.createMailDraft.mockResolvedValue({ ok: true, value: { id: 'cnew', revision: 1, updatedAt } })
    const res = await create(req('POST', { scenario: 'notification', content: { version: 1 } }))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ id: 'cnew', revision: 1, updatedAt: updatedAt.toISOString() })
    const [input, allowed, actor] = h.store.createMailDraft.mock.calls[0]
    expect(input).toEqual({ name: '', scenario: 'notification', content: { version: 1 } })
    expect(allowed).toEqual(['marketing_email', 'notify'])
    expect(actor.user).toBe(ADMIN)
  })

  it.each([
    [{ scenario: 'other', content: {} }, 'invalid_scenario'],
    [{ scenario: 'marketing', name: 'x'.repeat(121), content: {} }, 'invalid_name'],
    [{ scenario: 'marketing', name: 'a\u0007b', content: {} }, 'invalid_name'],
    [{ scenario: 'marketing', name: 5, content: {} }, 'invalid_name'],
    ['[1]', 'invalid_body'],
    ['not json', 'invalid_body'],
  ])('rejects %j with %s', async (body, error) => {
    const res = await create(req('POST', body))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(error)
    expect(h.store.createMailDraft).not.toHaveBeenCalled()
  })

  it('maps store failures: forbidden access 403, invalid content 400 with its path', async () => {
    h.store.createMailDraft.mockResolvedValueOnce({ ok: false, error: 'forbidden' })
    expect((await create(req('POST', { scenario: 'marketing', content: {} }))).status).toBe(403)
    h.store.createMailDraft.mockResolvedValueOnce({ ok: false, error: 'invalid_content', path: 'document.blocks.0', reason: 'too_long' })
    const res = await create(req('POST', { scenario: 'marketing', content: {} }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_content', path: 'document.blocks.0', reason: 'too_long' })
    h.store.createMailDraft.mockResolvedValueOnce({ ok: false, error: 'attachment_not_found', names: ['1-a-x.pdf'] })
    const missing = await create(req('POST', { scenario: 'marketing', content: {} }))
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({ error: 'attachment_not_found', names: ['1-a-x.pdf'] })
  })
})

describe('/drafts/[id]', () => {
  it('answers 404 for a malformed id without touching the store', async () => {
    expect((await read(req('GET'), params('../x'))).status).toBe(404)
    expect((await save(req('PUT', { expectedRevision: 1, content: {} }), params('a b'))).status).toBe(404)
    expect(h.store.getMailDraft).not.toHaveBeenCalled()
    expect(h.store.saveMailDraft).not.toHaveBeenCalled()
  })

  it('GET answers 404 for a draft the caller may not hold', async () => {
    h.store.getMailDraft.mockResolvedValue(null)
    const res = await read(req('GET'), params())
    expect(res.status).toBe(404)
  })

  it('PUT requires a positive integer revision', async () => {
    for (const expectedRevision of [undefined, 0, 1.5, '2']) {
      const res = await save(req('PUT', { expectedRevision, content: {} }), params())
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('invalid_revision')
    }
    expect(h.store.saveMailDraft).not.toHaveBeenCalled()
  })

  it('PUT answers 409 draft_conflict with who saved the newer revision', async () => {
    h.store.saveMailDraft.mockResolvedValue({ ok: false, error: 'draft_conflict', revision: 4, updatedAt, updatedByName: 'Anna' })
    const res = await save(req('PUT', { expectedRevision: 3, content: {}, name: ' Decembris ' }), params())
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'draft_conflict', revision: 4, updatedAt: updatedAt.toISOString(), updatedByName: 'Anna' })
    expect(h.store.saveMailDraft).toHaveBeenCalledWith('cdraft1', { expectedRevision: 3, content: {}, name: 'Decembris' }, ['marketing_email', 'notify'], expect.anything())
  })

  it('PUT answers 409 draft_not_editable for a draft being or already sent', async () => {
    h.store.saveMailDraft.mockResolvedValue({ ok: false, error: 'draft_not_editable', status: 'sending' })
    const res = await save(req('PUT', { expectedRevision: 3, content: {} }), params())
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'draft_not_editable', status: 'sending' })
  })

  it('PUT returns the new revision', async () => {
    h.store.saveMailDraft.mockResolvedValue({ ok: true, value: { revision: 4, updatedAt } })
    const res = await save(req('PUT', { expectedRevision: 3, content: {} }), params())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ revision: 4, updatedAt: updatedAt.toISOString() })
  })

  it('PATCH requires a name and a revision', async () => {
    expect((await rename(req('PATCH', { expectedRevision: 1 }), params())).status).toBe(400)
    expect((await rename(req('PATCH', { name: 'x' }), params())).status).toBe(400)
    h.store.renameMailDraft.mockResolvedValue({ ok: false, error: 'not_found' })
    expect((await rename(req('PATCH', { expectedRevision: 1, name: 'x' }), params())).status).toBe(404)
  })

  it('DELETE requires a revision and maps the result', async () => {
    expect((await remove(req('DELETE'), params())).status).toBe(400)
    h.store.deleteMailDraft.mockResolvedValueOnce({ ok: true, value: { id: 'cdraft1' } })
    const ok = await remove(req('DELETE', { expectedRevision: 2 }), params())
    expect(await ok.json()).toEqual({ ok: true })
    h.store.deleteMailDraft.mockResolvedValueOnce({ ok: false, error: 'draft_not_editable', status: 'sending' })
    expect((await remove(req('DELETE', { expectedRevision: 2 }), params())).status).toBe(409)
  })

  it('duplicate answers 201, or 404 for a draft the caller may not hold', async () => {
    h.store.duplicateMailDraft.mockResolvedValueOnce({ ok: true, value: { id: 'ccopy', revision: 1, updatedAt } })
    const res = await duplicate(req('POST', { name: 'Kopija' }), params())
    expect(res.status).toBe(201)
    expect(h.store.duplicateMailDraft).toHaveBeenCalledWith('cdraft1', { name: 'Kopija' }, ['marketing_email', 'notify'], expect.anything())
    h.store.duplicateMailDraft.mockResolvedValueOnce({ ok: false, error: 'not_found' })
    expect((await duplicate(req('POST'), params())).status).toBe(404)
  })
})
