import type { NextRequest } from 'next/server'
import { getScheduledSubscriptions } from '@/lib/admin/broadcast-audience'
import { prisma } from '@/lib/prisma'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { scheduledMailingId } from '@/lib/mailings/scheduled-input'
import { scheduleJson, scheduleRequest } from '@/lib/mailings/scheduled-http'
import { readBody } from '@/lib/mailings/saved-mail-http'
import { maskRecipient } from '@/lib/mailings/send-store'

export const runtime = 'nodejs'

export async function POST(request: NextRequest): Promise<Response> {
  return scheduleRequest(request, async ({ user }) => {
    if (!mailingCapabilities(user).canMarketingEmail) return scheduleJson({ error: 'forbidden' }, 403)
    const body = await readBody(request)
    if (!body) return scheduleJson({ error: 'invalid_body' }, 400)
    const after = scheduledMailingId.optional().safeParse(body.after)
    if (!after.success) return scheduleJson({ error: 'invalid_cursor' }, 400)
    if (body.search !== undefined && typeof body.search !== 'string') return scheduleJson({ error: 'invalid_search' }, 400)
    const search = typeof body.search === 'string' ? body.search.trim() : ''
    if (search.length > 320) return scheduleJson({ error: 'invalid_search' }, 400)
    const rows = await getScheduledSubscriptions(prisma, { after: after.data, search, take: 51 })
    return scheduleJson({
      subscriptions: rows.slice(0, 50).map(({ id, address }) => ({ id, emailMask: maskRecipient(address) })),
      next: rows.length > 50 ? rows[49].id : null,
    })
  })
}
