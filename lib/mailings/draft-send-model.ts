/**
 * Sending a saved draft (stage 4b, docs/tasks/email-marketing.md): which route a draft goes to,
 * the request body that route already accepts (built from the saved content, never from the
 * form), and the draft's status after delivery (owner decisions Д2, Д3). Pure: safe in client
 * bundles and shared with the form's own account send body.
 */
import type { NotificationChannelChoice, NotificationType } from '@/lib/notification-eligibility'
import type { MailDraftContent, MailDraftStatus, MailScenario } from '@/lib/mailings/saved-mail'

export const BROADCAST_AUDIENCE_KINDS = ['marketing_all', 'manual', 'subscribers_no_account', 'segment'] as const
export type DraftSendRoute = 'broadcast' | 'accounts'

/** The channel choice only narrows each client's own settings; these say what the form must hold. */
export const channelSendsEmail = (channel: NotificationChannelChoice): boolean => channel !== 'app'
export const channelCreatesCard = (channel: NotificationChannelChoice): boolean => channel !== 'email'

type Doc = { version: 1; preheader?: string; blocks: unknown[] }

/** The letter as sent: an empty preheader is left out, a filled one trimmed (as the form did). */
export function documentForSend<T extends Doc>(doc: T): T {
  const { preheader, ...rest } = doc
  return (preheader?.trim() ? { ...rest, preheader: preheader.trim() } : rest) as T
}

/** The route of a draft: a broadcast audience, or client accounts; null without an audience. */
export function draftSendRoute(scenario: MailScenario, content: Pick<MailDraftContent, 'audience'>): DraftSendRoute | null {
  const kind = content.audience?.kind
  if (!kind) return null
  if (kind === 'accounts') return 'accounts'
  return scenario === 'marketing' ? 'broadcast' : null
}

export type AccountSendBodyInput = {
  userIds: string[]
  type: NotificationType
  channel: NotificationChannelChoice
  subject: string
  doc: unknown
  card: { title: string; message: string; link: string; image: string }
  attachments: { path: string; name: string }[]
}

/**
 * The /api/admin/notifications/send body (fields added in stage 3, the old ones still accepted):
 * `email` only when the channel sends email, `app` only when it creates a card. `title` is required
 * by the route (audit and the default subject): the card title, or the subject for email only.
 */
export function accountSendBody(input: AccountSendBodyInput): Record<string, unknown> {
  const sendsEmail = channelSendsEmail(input.channel)
  const createsCard = channelCreatesCard(input.channel)
  const link = input.card.link.trim()
  const app = createsCard ? {
    title: input.card.title.trim(),
    message: input.card.message.trim(),
    ...(link ? { link } : {}),
    ...(input.card.image ? { image: input.card.image } : {}),
  } : null
  return {
    userIds: input.userIds,
    type: input.type,
    channel: input.channel,
    title: app ? app.title : input.subject.trim(),
    ...(sendsEmail ? { email: { subject: input.subject.trim(), content: input.doc } } : {}),
    ...(app ? { app } : {}),
    attachments: input.attachments.map(({ path, name }) => ({ path, name })),
  }
}

/** The /api/admin/broadcast body of a draft with a broadcast audience (same as the form sent). */
export function broadcastBodyFromDraft(content: MailDraftContent): Record<string, unknown> {
  const audience = content.audience
  const target = audience?.kind === 'segment'
    ? (audience.segment && audience.segment !== 'all' ? { segment: audience.segment } : {})
    : audience?.kind === 'manual'
      ? { list: 'marketing_all', emails: audience.emails ?? [] }
      : { list: audience?.kind }
  return { audience: target, subject: content.subject.trim(), content: documentForSend(content.document) }
}

/** The /api/admin/notifications/send body of a draft addressed to client accounts. */
export function accountBodyFromDraft(content: MailDraftContent): Record<string, unknown> {
  return accountSendBody({
    userIds: content.audience?.userIds ?? [],
    type: content.type,
    channel: content.channel,
    subject: content.subject,
    doc: documentForSend(content.document),
    card: content.card,
    attachments: content.attachments,
  })
}

/**
 * What one send did: `delivered` — letters accepted by SMTP and account cards created;
 * `failed` — SMTP errors (an error may come after the server accepted the letter, so it proves
 * nothing either way); `interrupted` — the send stopped on an error after delivery had begun.
 */
export type DeliveryTally = { delivered: number; failed: number; interrupted: boolean }

/**
 * The draft's status after a send (Д2, Д3): `sent` — delivered without errors; `partial` —
 * something delivered and something not certain; `unknown` — nothing confirmed but something may
 * have gone out. Only when nothing was attempted or everyone was skipped before SMTP is delivery
 * reliably absent, and only then does the draft return to `draft`. Nothing is retried.
 */
export function draftSendOutcome(tally: DeliveryTally): Exclude<MailDraftStatus, 'sending'> {
  const uncertain = tally.failed > 0 || tally.interrupted
  if (tally.delivered > 0) return uncertain ? 'partial' : 'sent'
  return uncertain ? 'unknown' : 'draft'
}

/** A draft left `sending` this long is shown as «результат неизвестен» (the process may have stopped). */
export const SENDING_STALE_MS = 30 * 60 * 1000
