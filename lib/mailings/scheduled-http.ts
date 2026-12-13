import 'server-only'

import { NextResponse, type NextRequest } from 'next/server'
import { requireAdminPermission } from '@/lib/server-auth'
import { logApiError } from '@/lib/observability'
import type { SavedMailActor } from './draft-store'
import { scheduledMailingsEnabled } from './scheduled-input'
import { ScheduleError } from './scheduled-store'

export const privateScheduleHeaders = { 'Cache-Control': 'private, no-store' }

export function scheduleJson(body: object, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: privateScheduleHeaders })
}

export async function scheduleRequest(
  request: NextRequest, run: (actor: SavedMailActor) => Promise<Response>,
): Promise<Response> {
  if (!scheduledMailingsEnabled()) return scheduleJson({ error: 'not_found' }, 404)
  try {
    const user = await requireAdminPermission('marketing.manage')
    if (user instanceof NextResponse) {
      user.headers.set('Cache-Control', privateScheduleHeaders['Cache-Control'])
      return user
    }
    return await run({ request, user })
  } catch (error) {
    if (error instanceof ScheduleError) return scheduleJson({ error: error.code, ...error.details }, error.status)
    logApiError('scheduled_mailings_request_failed')
    return scheduleJson({ error: 'internal_error' }, 500)
  }
}
