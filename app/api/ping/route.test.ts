import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

import { GET, HEAD } from './route'

describe('/api/ping', () => {
  it('returns a non-cacheable 200 response for GET without external calls', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const response = GET()

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store, max-age=0')
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(await response.text()).toBe('ok\n')
    expect(fetchMock).not.toHaveBeenCalled()

    vi.unstubAllGlobals()
  })

  it('returns the same non-cacheable status for HEAD with no body', async () => {
    const response = HEAD()

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store, max-age=0')
    expect(await response.text()).toBe('')
  })

  it('stays dependency-free', () => {
    const source = readFileSync(new URL('./route.ts', import.meta.url), 'utf8')

    expect(source).not.toMatch(/^\s*import\s/m)
    expect(source).not.toContain('import(')
    expect(source).not.toContain('fetch(')
  })
})
