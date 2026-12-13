import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'
import { mailingGuide } from '@/app/[lang]/admin/mailings/guide/guide-content'

const auth = vi.hoisted(() => ({ require: vi.fn() }))
vi.mock('@/lib/server-auth', () => ({ requireAdminPermission: auth.require }))

function download(lang: string, document: string): Promise<Response> {
  return GET(new Request('http://localhost'), { params: Promise.resolve({ lang, document }) })
}

describe('admin mailings guide downloads', () => {
  beforeEach(() => {
    auth.require.mockReset()
    auth.require.mockResolvedValue({ id: 'synthetic-admin' })
  })

  it('uses the mailings permission', async () => {
    auth.require.mockResolvedValue(new Response(null, { status: 403 }))
    expect((await download('ru', 'guide')).status).toBe(403)
    expect(auth.require).toHaveBeenCalledWith('marketing.manage')
  })

  it('rejects unknown languages and document names', async () => {
    expect((await download('xx', 'guide')).status).toBe(404)
    expect((await download('lv', 'unknown')).status).toBe(404)
  })

  it.each(['ru', 'lv', 'en'] as const)('downloads an illustrated guide and a compact checklist in %s', async lang => {
    const data = mailingGuide(lang)
    const guide = await download(lang, 'guide')
    expect(guide.headers.get('Content-Disposition')).toContain(`guide-${lang}.html`)
    const html = await guide.text()
    expect(html).toContain(data.title)
    expect(html).toContain(data.sections[data.sections.length - 1].title)
    expect(data.sections.map(({ id }) => id)).toEqual(['start', 'marketing', 'service', 'consent', 'editor', 'test', 'drafts', 'history', 'scheduled'])
    expect(html.match(/data:image\/jpeg;base64,/gu)).toHaveLength(7)
    const memo = await download(lang, 'memo')
    expect(memo.headers.get('Content-Disposition')).toContain(`memo-${lang}.html`)
    const checklist = await memo.text()
    expect(checklist).toContain(data.memoTitle)
    expect(checklist).not.toContain('data:image')
  })
})
