import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const h = vi.hoisted(() => ({
  auth: 'ok' as 'ok' | 'unauthorized' | 'forbidden',
  caps: { canOpen: true, canMarketingEmail: true, canNotify: true },
  store: {
    listMailTemplates: vi.fn(),
    getMailTemplate: vi.fn(),
    createMailTemplate: vi.fn(),
    saveMailTemplate: vi.fn(),
    renameMailTemplate: vi.fn(),
    deleteMailTemplate: vi.fn(),
    duplicateMailTemplate: vi.fn(),
  },
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/server-auth', () => ({
  requireAdminPermission: vi.fn(async (permission: string) => {
    if (h.auth === 'unauthorized') return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    if (h.auth === 'forbidden') return NextResponse.json({ error: 'forbidden', permission }, { status: 403 })
    return { id: 'admin-1', email: 'admin@example.test', platformRole: 'admin' }
  }),
}))
vi.mock('@/lib/mailings/capabilities', () => ({ mailingCapabilities: vi.fn(() => h.caps) }))
vi.mock('@/lib/mailings/template-store', () => h.store)
vi.mock('@/lib/observability', () => ({ logApiError: vi.fn() }))

import { GET as list, POST as create } from './route'
import { DELETE as remove, GET as read, PATCH as rename, PUT as save } from './[id]/route'
import { POST as duplicate } from './[id]/duplicate/route'

const url = 'http://localhost/api/admin/mailings/templates'
const req = (method: string, body?: unknown) => new NextRequest(url, {
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
})
const params = (id = 'ctpl1') => ({ params: Promise.resolve({ id }) })
const updatedAt = new Date('2026-12-11T12:00:00Z')

beforeEach(() => {
  vi.clearAllMocks()
  h.auth = 'ok'
  h.caps = { canOpen: true, canMarketingEmail: true, canNotify: true }
})

it.each([['unauthorized', 401], ['forbidden', 403]] as const)('%s → %i on every route, store untouched', async (auth, status) => {
  h.auth = auth
  const responses = await Promise.all([
    list(),
    create(req('POST', { kind: 'marketing', content: {} })),
    read(req('GET'), params()),
    save(req('PUT', { expectedRevision: 1, content: {} }), params()),
    rename(req('PATCH', { expectedRevision: 1, name: 'x' }), params()),
    remove(req('DELETE', { expectedRevision: 1 }), params()),
    duplicate(req('POST', {}), params()),
  ])
  expect(responses.map((res) => res.status)).toEqual(Array(7).fill(status))
  for (const fn of Object.values(h.store)) expect(fn).not.toHaveBeenCalled()
})

describe('templates', () => {
  it('every user of the centre reads them; editable kinds follow canNotify', async () => {
    h.store.listMailTemplates.mockResolvedValue([])
    h.caps = { canOpen: true, canMarketingEmail: false, canNotify: false }
    expect(await (await list()).json()).toEqual({ templates: [], editableKinds: ['marketing'] })
    h.caps = { canOpen: true, canMarketingEmail: true, canNotify: true }
    expect(await (await list()).json()).toEqual({ templates: [], editableKinds: ['marketing', 'service'] })
  })

  it('passes editable kinds to writes; a service template without canNotify is 403', async () => {
    h.caps = { canOpen: true, canMarketingEmail: true, canNotify: false }
    h.store.createMailTemplate.mockResolvedValue({ ok: false, error: 'forbidden' })
    const res = await create(req('POST', { kind: 'service', content: {} }))
    expect(res.status).toBe(403)
    expect(h.store.createMailTemplate).toHaveBeenCalledWith({ name: '', kind: 'service', content: {} }, ['marketing'], expect.anything())
  })

  it('rejects an unknown kind', async () => {
    const res = await create(req('POST', { kind: 'system', content: {} }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_kind')
  })

  it('GET of a missing template is 404', async () => {
    h.store.getMailTemplate.mockResolvedValue(null)
    expect((await read(req('GET'), params())).status).toBe(404)
  })

  it('PUT answers 409 template_conflict on a newer revision', async () => {
    h.store.saveMailTemplate.mockResolvedValue({ ok: false, error: 'template_conflict', revision: 7, updatedAt, updatedByName: 'Anna' })
    const res = await save(req('PUT', { expectedRevision: 6, content: {} }), params())
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'template_conflict', revision: 7, updatedAt: updatedAt.toISOString(), updatedByName: 'Anna' })
  })

  it('PATCH, DELETE and duplicate validate input and map results', async () => {
    expect((await rename(req('PATCH', { expectedRevision: 1, name: 'x'.repeat(121) }), params())).status).toBe(400)
    expect((await remove(req('DELETE', {}), params())).status).toBe(400)
    h.store.deleteMailTemplate.mockResolvedValue({ ok: true, value: { id: 'ctpl1' } })
    expect(await (await remove(req('DELETE', { expectedRevision: 1 }), params())).json()).toEqual({ ok: true })
    h.store.duplicateMailTemplate.mockResolvedValue({ ok: true, value: { id: 'ccopy', revision: 1, updatedAt } })
    expect((await duplicate(req('POST', {}), params())).status).toBe(201)
  })
})
