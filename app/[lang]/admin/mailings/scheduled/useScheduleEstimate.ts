'use client'

import { useEffect, useState } from 'react'
import type { MailDraftContent, MailScenario } from '@/lib/mailings/saved-mail'
import { isScheduledBroadcast } from '@/lib/mailings/scheduled-content'
import type { ScheduledAudience } from '@/lib/mailings/scheduled-input'
import { debouncedRequest } from '../debounced-request'
import type { AudienceCount } from '../mailing-blockers'
import { jsonBody, ScheduleApiError, scheduleRequest, type Estimate } from './model'

const COUNT_DELAY_MS = 400

export type ScheduleEstimate = {
  /** Whether recipients are chosen at all: without them nothing is counted. */
  chosen: boolean
  count: AudienceCount
  estimate: Estimate | null
  error: string
  retry: () => void
}

/**
 * Counts the scheduled audience by itself whenever it changes. Only what decides who receives the
 * mailing is sent, so writing the letter never counts again. An answer belongs to the request key
 * it was asked for: another audience is never shown with it.
 */
export function useScheduleEstimate(
  scenario: MailScenario, { type, channel }: Pick<MailDraftContent, 'type' | 'channel'>, audience: ScheduledAudience, active = true,
): ScheduleEstimate {
  const key = JSON.stringify({ scenario, type, channel: isScheduledBroadcast(audience) ? 'email' : channel, audience })
  const chosen = !('ids' in audience) || audience.ids.length > 0
  const [outcome, setOutcome] = useState<{ key: string; estimate: Estimate } | { key: string; error: string }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!active || !chosen) return
    return debouncedRequest(
      signal => scheduleRequest<{ estimate: Estimate }>('/estimate', { ...jsonBody('POST', JSON.parse(key) as object), signal }),
      COUNT_DELAY_MS,
      answer => setOutcome('value' in answer ? { key, estimate: answer.value.estimate }
        : { key, error: answer.error instanceof ScheduleApiError ? answer.error.code : 'network' }),
    )
  }, [active, attempt, chosen, key])
  const current = chosen && outcome?.key === key ? outcome : undefined
  const estimate = current && 'estimate' in current ? current.estimate : null
  return {
    chosen, estimate,
    count: estimate ?? (current ? 'failed' : 'counting'),
    error: current && 'error' in current ? current.error : '',
    retry: () => { setOutcome(undefined); setAttempt(value => value + 1) },
  }
}
