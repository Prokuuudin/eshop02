/**
 * Old-form mailings (plain text body + optional banner, or a notification title/message/link)
 * rendered through the one document renderer (lib/mailings/render-document.ts): the content is
 * converted to a MailDocument v1 first, so old requests, the current preview and new documents
 * share one HTML/plain-text layout. Pure: no I/O, safe in client bundles.
 *
 * Delivery rules (who receives what) are not decided here: see lib/admin/broadcast-audience.ts,
 * lib/notification-eligibility.ts and lib/marketing-suppression.ts.
 */
import type { NotificationType } from '@/lib/notification-eligibility'
import { legacyBroadcastDocument, legacyNotificationDocument } from '@/lib/mailings/document'
import { renderMailDocument, type RenderedEmail } from '@/lib/mailings/render-document'

export { renderVars } from '@/lib/mailings/document'
export { UNSUBSCRIBE_LABELS, UNSUBSCRIBE_TEXT, type RenderedEmail } from '@/lib/mailings/render-document'

/**
 * Label of the link in a notification email. The send has no per-recipient language, so it is
 * written in all three, like the unsubscribe footer.
 */
export const OPEN_LINK_LABELS = ['Открыть', 'Open', 'Atvērt'] as const
export const OPEN_LINK_TEXT = OPEN_LINK_LABELS.join(' / ')

export type EmailBanner = { src: string; alt: string; link: string }

export const NOTIFICATION_ACCENT: Record<NotificationType, string> = {
  info: '#4f46e5',
  success: '#059669',
  warning: '#d97706',
  promo: '#7c3aed',
}

/**
 * A marketing broadcast in the old form: the personalised body as plain text (paragraphs at
 * blank lines, line breaks kept), an optional banner after it and the signed unsubscribe footer.
 */
export function renderBroadcastEmail(input: { body: string; banner: EmailBanner | null; unsubUrl: string }): RenderedEmail {
  const banner = input.banner
  const doc = legacyBroadcastDocument(input.body, banner ? { asset: 'banner', alt: banner.alt, link: banner.link } : null)
  return renderMailDocument(doc, { siteUrl: '', assetSrc: () => banner?.src ?? '', unsubUrl: input.unsubUrl })
}

/**
 * An admin notification email in the old form. `link` is an absolute URL (site URL + internal
 * path) or null; `unsubUrl` is set for promo only (a marketing email), null otherwise.
 */
export function renderNotificationEmail(input: {
  title: string
  message: string
  type: NotificationType
  link: string | null
  unsubUrl: string | null
}): RenderedEmail {
  const doc = legacyNotificationDocument(input.title, input.message, input.link, OPEN_LINK_TEXT)
  return renderMailDocument(doc, { siteUrl: '', assetSrc: () => '', unsubUrl: input.unsubUrl, accent: NOTIFICATION_ACCENT[input.type] })
}
