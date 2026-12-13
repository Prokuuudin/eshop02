import type { NextRequest } from 'next/server'
import { BROADCAST_BANNER_MAX_BYTES } from '@/lib/broadcast-banner'
import { scheduledMailingId } from '@/lib/mailings/scheduled-input'
import { scheduleJson, scheduleRequest } from '@/lib/mailings/scheduled-http'
import { getScheduledMailing, uploadScheduledImage } from '@/lib/mailings/scheduled-store'

export const runtime = 'nodejs'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return scheduleRequest(request, async actor => {
    const id = scheduledMailingId.safeParse((await params).id)
    if (!id.success || !await getScheduledMailing(id.data, actor.user)) return scheduleJson({ error: 'not_found' }, 404)
    const rawRevision = request.headers.get('x-mailing-revision')
    const revision = Number(rawRevision)
    if (!rawRevision || !/^\d+$/u.test(rawRevision) || !Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647) {
      return scheduleJson({ error: 'invalid_revision' }, 400)
    }
    if (Number(request.headers.get('content-length')) > BROADCAST_BANNER_MAX_BYTES) {
      return scheduleJson({ error: 'file_too_large' }, 413)
    }
    const reader = request.body?.getReader()
    if (!reader) return scheduleJson({ error: 'file_required' }, 400)
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > BROADCAST_BANNER_MAX_BYTES) {
          await reader.cancel()
          return scheduleJson({ error: 'file_too_large' }, 413)
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const bytes = Buffer.concat(chunks, size)
    const result = await uploadScheduledImage(id.data, revision, bytes, request.headers.get('content-type') ?? '', actor)
    return scheduleJson({ ...result, path: '/api/admin/mailings/scheduled/' + id.data + '/images/' + result.name }, 201)
  })
}
