import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'
import { BROADCAST_BANNER_MAX_BYTES, isBroadcastBannerName } from '@/lib/broadcast-banner'

const { mediaCreateMock, requireAdminMock } = vi.hoisted(() => ({
  mediaCreateMock: vi.fn(),
  requireAdminMock: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/media-asset-store', () => ({
  createMediaAsset: mediaCreateMock,
  mediaPath: (name: string) => `/api/media/${name}`,
}))
vi.mock('@/lib/server-auth', () => ({
  requireAdmin: requireAdminMock,
}))

import { POST } from './route'

const ADMIN_USER = { id: 'admin-1', email: 'admin@test.com', platformRole: 'admin' }

function makeRequest(file: File | null, purpose?: string): NextRequest {
  const fd = new FormData()
  if (file) fd.set('file', file)
  if (purpose) fd.set('purpose', purpose)
  return new NextRequest('http://localhost/api/admin/content/upload', {
    method: 'POST',
    body: fd,
    // undici требует duplex при теле-стриме
    duplex: 'half',
  } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: 'half' })
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
const MP4_BYTES = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])
const WEBM_BYTES = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d])

beforeEach(() => {
  vi.resetAllMocks()
  requireAdminMock.mockResolvedValue(ADMIN_USER)
})

describe('broadcast banner upload', () => {
  it.each(['jpeg', 'png'] as const)('stores a valid %s with a unique, protected name', async (format) => {
    const bytes = await sharp({ create: { width: 4, height: 2, channels: 3, background: '#edc' } })
      .toFormat(format).toBuffer()
    const file = new File([new Uint8Array(bytes)], 'photo', { type: `image/${format}` })
    const responses = await Promise.all([
      POST(makeRequest(file, 'broadcast-banner')),
      POST(makeRequest(file, 'broadcast-banner')),
    ])
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    const [first, second] = await Promise.all(responses.map((response) => response.json()))
    expect(isBroadcastBannerName(first.name)).toBe(true)
    expect(isBroadcastBannerName(second.name)).toBe(true)
    expect(first.name).not.toBe(second.name)
    expect(first.path).toBe(`/api/media/${first.name}`)
    expect(mediaCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: first.name, mimeType: `image/${format}`, size: bytes.length }),
      expect.objectContaining({ actor: ADMIN_USER }),
    )
  })

  it.each([
    ['image/png', PNG_BYTES, 'unsupported_file_type'],
    ['image/jpeg', MP4_BYTES, 'unsupported_file_type'],
    ['video/mp4', MP4_BYTES, 'unsupported_file_type'],
    ['image/png', new Uint8Array(BROADCAST_BANNER_MAX_BYTES + 1), 'file_too_large'],
  ] as const)('rejects invalid %s content before storage (%s)', async (mime, bytes, error) => {
    const response = await POST(makeRequest(new File([bytes], 'file', { type: mime }), 'broadcast-banner'))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error })
    expect(mediaCreateMock).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/content/upload', () => {
  it.each([['video/mp4', 'banner.mp4', MP4_BYTES], ['video/webm', 'banner.webm', WEBM_BYTES]] as const)('stores %s video from a computer', async (mimeType, name, bytes) => {
    const res = await POST(makeRequest(new File([bytes], name, { type: mimeType })))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ mimeType, originalName: name })
    expect(mediaCreateMock).toHaveBeenCalledWith(expect.objectContaining({ mimeType, size: bytes.length }), expect.objectContaining({ actor: ADMIN_USER }))
  })
  it('allows videos larger than the photo limit', async () => {
    const bytes = new Uint8Array(10 * 1024 * 1024 + 1)
    bytes.set(MP4_BYTES)
    expect((await POST(makeRequest(new File([bytes], 'banner.mp4', { type: 'video/mp4' })))).status).toBe(200)
  })
  it('rejects videos over 50 MB', async () => {
    const file = new File([new Uint8Array(50 * 1024 * 1024 + 1)], 'large.mp4', { type: 'video/mp4' })
    const res = await POST(makeRequest(file))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('file_too_large')
    expect(mediaCreateMock).not.toHaveBeenCalled()
  })
  it('rejects active content disguised as video', async () => {
    expect((await POST(makeRequest(new File(['<script>bad</script>'], 'banner.mp4', { type: 'video/mp4' })))).status).toBe(400)
    expect(mediaCreateMock).not.toHaveBeenCalled()
  })
  it('rejects non-admins', async () => {
    requireAdminMock.mockResolvedValue(
      NextResponse.json({ error: 'forbidden' }, { status: 403 })
    )
    const res = await POST(makeRequest(new File([new Uint8Array(4)], 'a.png', { type: 'image/png' })))
    expect(res.status).toBe(403)
    expect(mediaCreateMock).not.toHaveBeenCalled()
  })

  it('requires a file', async () => {
    const res = await POST(makeRequest(null))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('file_is_required')
  })

  it('rejects SVG (stored XSS)', async () => {
    const svg = new File(['<svg/>'], 'evil.svg', { type: 'image/svg+xml' })
    const res = await POST(makeRequest(svg))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('unsupported_file_type')
  })

  it('rejects files over 10MB', async () => {
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' })
    const res = await POST(makeRequest(big))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('file_too_large')
  })

  it('stores the file in the DB and returns /api/media path', async () => {
    mediaCreateMock.mockResolvedValue({})
    const file = new File([PNG_BYTES], 'My Photo.PNG', { type: 'image/png' })

    const res = await POST(makeRequest(file))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.path).toMatch(/^\/api\/media\/\d+-my-photo\.png$/)
    expect(body.originalName).toBe('My Photo.PNG')
    expect(body.size).toBe(PNG_BYTES.length)
    expect(body.mimeType).toBe('image/png')

    const [createArg, auditContext] = mediaCreateMock.mock.calls[0] as [
      { name: string; mimeType: string; size: number; bytes: Uint8Array },
      { actor: unknown; request: unknown },
    ]
    expect(createArg.name).toMatch(/^\d+-my-photo\.png$/)
    expect(createArg.mimeType).toBe('image/png')
    expect(createArg.size).toBe(PNG_BYTES.length)
    expect(Array.from(createArg.bytes)).toEqual(Array.from(PNG_BYTES))
    expect(auditContext.actor).toBe(ADMIN_USER)
    expect(auditContext.request).toBeInstanceOf(NextRequest)
  })

  it('returns the existing 500 contract when the upload or its audit fails', async () => {
    mediaCreateMock.mockRejectedValue(new Error('audit unavailable'))
    const res = await POST(makeRequest(new File([PNG_BYTES], 'a.png', { type: 'image/png' })))
    expect(res.status).toBe(500)
    expect((await res.json()).error).toBe('failed_to_upload_file')
  })

  it('rejects active content disguised with an allowed MIME type', async () => {
    const spoofed = new File(['<script>alert(1)</script>'], 'photo.png', { type: 'image/png' })
    const res = await POST(makeRequest(spoofed))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('unsupported_file_type')
    expect(mediaCreateMock).not.toHaveBeenCalled()
  })
})
