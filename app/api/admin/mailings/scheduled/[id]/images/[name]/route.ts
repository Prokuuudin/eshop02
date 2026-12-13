import { NextResponse, type NextRequest } from 'next/server'
import { isBroadcastBannerName } from '@/lib/broadcast-banner'
import { scheduledMailingId } from '@/lib/mailings/scheduled-input'
import { privateScheduleHeaders, scheduleJson, scheduleRequest } from '@/lib/mailings/scheduled-http'
import { getScheduledImage } from '@/lib/mailings/scheduled-store'

export const runtime = 'nodejs'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string; name: string }> }): Promise<Response> {
  return scheduleRequest(request, async ({ user }) => {
    const { id, name } = await params
    const image = scheduledMailingId.safeParse(id).success && isBroadcastBannerName(name)
      ? await getScheduledImage(id, name, user) : null
    if (!image) return scheduleJson({ error: 'not_found' }, 404)
    return new NextResponse(image.data, { headers: {
      ...privateScheduleHeaders, 'Content-Type': image.mimeType, 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    } })
  })
}
