import { z } from 'zod'
import type { NextRequest } from 'next/server'
import { readBody } from '@/lib/mailings/saved-mail-http'
import { MAIL_SCENARIOS } from '@/lib/mailings/saved-mail'
import { scheduledAudience } from '@/lib/mailings/scheduled-input'
import { scheduleJson, scheduleRequest } from '@/lib/mailings/scheduled-http'
import { previewScheduledAudience } from '@/lib/mailings/scheduled-store'

export const runtime = 'nodejs'
const inputSchema = z.strictObject({ scenario: z.enum(MAIL_SCENARIOS), content: z.unknown(), audience: scheduledAudience })

export async function POST(request: NextRequest): Promise<Response> {
  return scheduleRequest(request, async ({ user }) => {
    const input = inputSchema.safeParse(await readBody(request))
    if (!input.success) return scheduleJson({ error: 'invalid_schedule' }, 400)
    return scheduleJson({ estimate: await previewScheduledAudience(input.data, user) })
  })
}
