import { escapeHtml } from '@/lib/escape-html'
import { logOperationalEvent } from '@/lib/observability'
import type { ClientSyncAlert } from './run'

type SendEmail = (to: string, subject: string, html: string) => Promise<void>

async function defaultSendEmail(to: string, subject: string, html: string): Promise<void> {
  const { sendEmail } = await import('@/lib/mailer')
  await sendEmail(to, subject, html)
}

/**
 * One e-mail per halted or failed GrinS client sync run, to GRINS_CLIENTS_ALERT_EMAIL
 * (production: info@hairshop.lv), falling back to SYNC_ALERT_EMAIL. No personal data in the
 * message. Never throws: a missing recipient or mailer failure must not mask the sync result.
 */
export async function sendClientSyncAlert(
  alert: ClientSyncAlert,
  deps: { env?: Record<string, string | undefined>; sendEmail?: SendEmail } = {},
): Promise<'sent' | 'skipped' | 'failed'> {
  const env = deps.env ?? process.env
  const to = env.GRINS_CLIENTS_ALERT_EMAIL?.trim() || env.SYNC_ALERT_EMAIL?.trim()
  if (!to) {
    logOperationalEvent({ event: 'grins_client_sync_alert_skipped', level: 'warn', reason: 'no alert recipient configured' })
    return 'skipped'
  }
  const lines = [
    alert.status === 'halted' ? 'GrinS client sync was STOPPED by a safety check.' : 'GrinS client sync FAILED.',
    `Time: ${alert.at.toISOString()}`,
    `Client export: ${alert.sourceRunId ?? '(not read)'}`,
    `Reason: ${alert.reason}`,
    '',
    'The run is rolled back as a whole, so it should have written nothing; the status in the admin panel confirms it.',
    'Details: admin panel -> Import -> GrinS client sync. The next scheduled run retries automatically.',
  ]
  const html = `<pre style="font-family:monospace;white-space:pre-wrap">${escapeHtml(lines.join('\n'))}</pre>`
  try {
    await (deps.sendEmail ?? defaultSendEmail)(to, `[hairshoppro] GrinS client sync ${alert.status} ${alert.at.toISOString()}`, html)
    logOperationalEvent({ event: 'grins_client_sync_alert_sent', status: alert.status })
    return 'sent'
  } catch (err) {
    logOperationalEvent({ event: 'grins_client_sync_alert_failed', level: 'error', error: err instanceof Error ? err.message : String(err) })
    return 'failed'
  }
}
