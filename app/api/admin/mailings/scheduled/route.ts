import type { NextRequest } from 'next/server'
import { readBody } from '@/lib/mailings/saved-mail-http'
import { scheduleCreate, scheduledMailingId } from '@/lib/mailings/scheduled-input'
import { scheduleJson, scheduleRequest } from '@/lib/mailings/scheduled-http'
import { createScheduledMailing, listScheduledMailings } from '@/lib/mailings/scheduled-store'

export const runtime = 'nodejs'

export async function GET(request: NextRequest): Promise<Response> {
  return scheduleRequest(request, async ({ user }) => {
    const after = request.nextUrl.searchParams.get('after')
    if (after !== null && !scheduledMailingId.safeParse(after).success) return scheduleJson({ error: 'invalid_cursor' }, 400)
    return scheduleJson(await listScheduledMailings(user, after ?? undefined))
  })
}

export async function POST(request: NextRequest): Promise<Response> {
  return scheduleRequest(request, async actor => {
    const input = scheduleCreate.safeParse(await readBody(request))
    if (!input.success) return scheduleJson({ error: 'invalid_schedule', path: input.error.issues[0]?.path.join('.') }, 400)
    return scheduleJson(await createScheduledMailing(input.data, actor))
  })
}
