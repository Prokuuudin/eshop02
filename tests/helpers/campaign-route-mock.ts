import { vi } from 'vitest'
import type { CampaignGroup, CampaignJob } from '@/lib/mailings/campaign'
import type { ExtendedTransactionClient } from '@/lib/prisma'

/** Route-only harness. Durable claim, ownership and replay are tested on PostgreSQL. */
export function simulateCampaign(tx: ExtendedTransactionClient, onCommit?: () => void) {
  return vi.fn(async (_attempt: unknown, plan: { jobs: CampaignJob[]; response: (groups: CampaignGroup[]) => object }) => {
    const groups: CampaignGroup[] = []
    for (const job of plan.jobs) {
      let reason = job.excludedReason ?? null
      let status: CampaignGroup['status'] = 'skipped'
      if (!reason && job.channel === 'email') {
        reason = await job.eligible?.() ?? null
        if (!reason) {
          const outcome = await job.submit?.('synthetic-correlation', async () => {}).catch(() => 'smtp_unknown' as const) ?? 'not_started'
          if (outcome === 'suppressed' || outcome === 'no_consent' || outcome === 'invitation_suppressed') reason = outcome
          else status = outcome
        }
      }
      if (!reason && job.channel === 'app') {
        const result = await job.create?.(tx)
        if (!result) throw new Error('test_app_job_missing')
        if ('reason' in result) reason = result.reason
        else status = 'app_created'
      }
      groups.push({ channel: job.channel, status, reason, count: 1 })
    }
    onCommit?.()
    return { status: 200, body: { ...plan.response(groups), ok: true, sendId: 'synthetic-send' } }
  })
}
