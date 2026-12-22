import { NextRequest, NextResponse } from 'next/server'
import { readBannersData } from '@/lib/banners-server-store'
import { sanitizeStoredLink } from '@/lib/safe-link'
import { isBannerLive } from '@/lib/banner-schedule'

export const runtime = 'nodejs'

export async function GET(request: NextRequest): Promise<Response> {
  const type = request.nextUrl.searchParams.get('type')
  const data = await readBannersData()
  const now = new Date()
  return NextResponse.json({
    banners: data.banners
      .filter((b) => isBannerLive(b, now) && (!type || b.type === type))
      .sort((a, b) => a.order - b.order)
      .map((b) => ({ ...b, link: sanitizeStoredLink(b.link) })),
  })
}
