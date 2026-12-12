import nodemailer from 'nodemailer'
import { logOperationalEvent } from '@/lib/observability'

function createTransport() {
  if (!process.env.SMTP_HOST) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('SMTP_HOST is required in production')
    }
    return null
  }
  if (!process.env.SMTP_FROM && !process.env.SMTP_USER && process.env.NODE_ENV === 'production') {
    throw new Error('SMTP_FROM or SMTP_USER is required in production')
  }
  const secure = process.env.SMTP_SECURE === 'true'
  const ignoreTLS = process.env.SMTP_IGNORE_TLS === 'true'
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    requireTLS: !secure && !ignoreTLS,
    ignoreTLS,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  })
}

function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export type SendEmailOptions = {
  /** Absolute URL that unsubscribes the recipient. Adds RFC 8058 one-click headers
   *  so mail clients can surface a native "Unsubscribe" control for marketing mail. */
  listUnsubscribeUrl?: string
  text?: string
  correlationId?: string
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>
}

function mailMessage(to: string, subject: string, html: string, options: SendEmailOptions) {
  const headers: Record<string, string> = {}
  if (options.listUnsubscribeUrl) {
    headers['List-Unsubscribe'] = `<${options.listUnsubscribeUrl}>`
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'
  }

  return {
    from: process.env.SMTP_FROM ?? process.env.SMTP_USER,
    to,
    subject,
    html,
    text: options.text ?? htmlToText(html),
    headers: Object.keys(headers).length ? headers : undefined,
    attachments: options.attachments?.length ? options.attachments : undefined,
  }
}

export async function sendEmail(to: string, subject: string, html: string, options: SendEmailOptions = {}): Promise<void> {
  const transport = createTransport()
  if (!transport) {
    logOperationalEvent({
      event: 'smtp_send_skipped',
      level: 'warn',
      correlationId: options.correlationId,
      reason: 'smtp_not_configured',
      recipientCount: to.split(',').filter(Boolean).length,
    })
    return
  }
  const message = mailMessage(to, subject, html, options)
  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await transport.sendMail(message)
      logOperationalEvent({ event: 'smtp_send_succeeded', correlationId: options.correlationId, attempt })
      return
    } catch (error) {
      lastError = error
      const responseCode = (error as { responseCode?: number }).responseCode
      const transient = responseCode === undefined || (responseCode >= 400 && responseCode < 500)
      logOperationalEvent({
        event: attempt === 3 || !transient ? 'smtp_send_failed' : 'smtp_send_retry',
        level: attempt === 3 || !transient ? 'error' : 'warn',
        alert: attempt === 3 || !transient,
        correlationId: options.correlationId,
        attempt,
        responseCode,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      })
      if (!transient || attempt === 3) break
      await new Promise((resolve) => setTimeout(resolve, attempt * 500))
    }
  }
  throw lastError
}

export type CampaignEmailResult = 'smtp_accepted' | 'failed_confirmed' | 'smtp_unknown' | 'not_started'

/** One submission through the existing transport. A lost final SMTP reply is never retried. */
export async function sendCampaignEmailOnce(
  to: string, subject: string, html: string, options: SendEmailOptions = {},
): Promise<CampaignEmailResult> {
  if (!to || /[,;]/u.test(to)) throw new Error('campaign_email_single_recipient_required')
  let transport: ReturnType<typeof createTransport>
  try {
    transport = createTransport()
  } catch {
    return 'not_started'
  }
  if (!transport) return 'not_started'
  try {
    const info = await transport.sendMail(mailMessage(to, subject, html, options))
    return info.accepted.length === 1 && info.rejected.length === 0 && /^250\b/u.test(info.response)
      ? 'smtp_accepted' : 'smtp_unknown'
  } catch (error) {
    const { responseCode, command } = (error ?? {}) as { responseCode?: number; command?: string }
    // A concrete negative SMTP reply is evidence. A socket/timeout code alone is not.
    if (typeof responseCode === 'number' && responseCode >= 400 && responseCode < 600
      && command && /^(?:CONN|EHLO|HELO|STARTTLS|AUTH(?: .*)?|MAIL FROM|RCPT TO|DATA)$/u.test(command)) {
      return 'failed_confirmed'
    }
    return 'smtp_unknown'
  }
}
