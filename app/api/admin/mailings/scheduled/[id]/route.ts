import type { NextRequest } from 'next/server'
import { readBody } from '@/lib/mailings/saved-mail-http'
import { scheduleChange, scheduledMailingId } from '@/lib/mailings/scheduled-input'
import { scheduleJson, scheduleRequest } from '@/lib/mailings/scheduled-http'
import { changeScheduledMailing, getScheduledMailing } from '@/lib/mailings/scheduled-store'

export const runtime = 'nodejs'
type Context = { params: Promise<{ id: string }> }

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  return scheduleRequest(request, async ({ user }) => {
    const id = scheduledMailingId.safeParse((await params).id)
    const mailing = id.success ? await getScheduledMailing(id.data, user) : null
    return mailing ? scheduleJson({ mailing }) : scheduleJson({ error: 'not_found' }, 404)
  })
}

export async function PATCH(request: NextRequest, { params }: Context): Promise<Response> {
  return scheduleRequest(request, async actor => {
    const id = scheduledMailingId.safeParse((await params).id)
    if (!id.success) return scheduleJson({ error: 'not_found' }, 404)
    const input = scheduleChange.safeParse(await readBody(request))
    if (!input.success) return scheduleJson({ error: 'invalid_schedule', path: input.error.issues[0]?.path.join('.') }, 400)
    return scheduleJson(await changeScheduledMailing(id.data, input.data, actor))
  })
}
