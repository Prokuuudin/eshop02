/**
 * Shared rendering of admin mailings: the HTML and plain text of a marketing broadcast and of
 * an admin notification email. Used by the send routes and by the admin preview, so the
 * preview shows the letter that is sent. Pure: no I/O, safe in client bundles.
 *
 * Delivery rules (who receives what) are not decided here: see lib/admin/broadcast-audience.ts,
 * lib/notification-eligibility.ts and lib/marketing-suppression.ts.
 */
import { escapeHtml } from '@/lib/escape-html'
import type { NotificationType } from '@/lib/notification-eligibility'

/** Owner-approved unsubscribe wording (2026-12-11), the same in every marketing email. */
export const UNSUBSCRIBE_LABELS = [
  'Отписаться от рекламных писем',
  'Unsubscribe from marketing emails',
  'Atteikties no reklāmas e-pastiem',
] as const
export const UNSUBSCRIBE_TEXT = UNSUBSCRIBE_LABELS.join(' / ')

/**
 * Label of the link in a notification email. The send has no per-recipient language, so it is
 * written in all three, like the unsubscribe footer.
 */
export const OPEN_LINK_LABELS = ['Открыть', 'Open', 'Atvērt'] as const
export const OPEN_LINK_TEXT = OPEN_LINK_LABELS.join(' / ')

export type RenderedEmail = { html: string; text: string }
export type EmailBanner = { src: string; alt: string; link: string }

const NOTIFICATION_ACCENT: Record<NotificationType, string> = {
  info: '#4f46e5',
  success: '#059669',
  warning: '#d97706',
  promo: '#7c3aed',
}

/** Replaces {name} placeholders; unknown placeholders stay as written. */
export function renderVars(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? `{${key}}`)
}

function footerHtml(unsubUrl: string | null): string {
  if (!unsubUrl) return ''
  const href = escapeHtml(unsubUrl)
  const links = UNSUBSCRIBE_LABELS.map((label) => `<a href="${href}" style="color:#6b7280">${label}</a>`).join(' / ')
  return `<hr style="margin:28px 0;border:none;border-top:1px solid #e5e7eb"/><p style="font-size:12px;color:#9ca3af;margin:0">${links}</p>`
}

function footerText(unsubUrl: string | null): string {
  return unsubUrl ? `${UNSUBSCRIBE_TEXT}: ${unsubUrl}` : ''
}

function bannerHtml(banner: EmailBanner | null): string {
  if (!banner) return ''
  const image = `<img src="${escapeHtml(banner.src)}" alt="${escapeHtml(banner.alt)}" width="552" style="display:block;width:552px;max-width:100%;height:auto;border:0"/>`
  return `<div style="margin-top:20px">${banner.link ? `<a href="${escapeHtml(banner.link)}">${image}</a>` : image}</div>`
}

function shell(inner: string): string {
  return `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111827">${inner}</div>`
}

const joinText = (parts: string[]): string => parts.filter(Boolean).join('\n\n')

/**
 * A marketing broadcast (Сегменты / центр «Рассылки»): the personalised body as plain text with
 * line breaks, an optional banner and the signed unsubscribe footer.
 */
export function renderBroadcastEmail(input: { body: string; banner: EmailBanner | null; unsubUrl: string }): RenderedEmail {
  const content = escapeHtml(input.body).replace(/\n/g, '<br>')
  const html = shell(`<div style="font-size:15px;line-height:1.7">${content}</div>${bannerHtml(input.banner)}${footerHtml(input.unsubUrl)}`)
  const text = joinText([input.body, input.banner?.alt ?? '', input.banner?.link ?? '', footerText(input.unsubUrl)])
  return { html, text }
}

/**
 * An admin notification email. `link` is an absolute URL (site URL + internal path) or null;
 * `unsubUrl` is set for promo only (a marketing email), null for info/success/warning.
 */
export function renderNotificationEmail(input: {
  title: string
  message: string
  type: NotificationType
  link: string | null
  unsubUrl: string | null
}): RenderedEmail {
  const accent = NOTIFICATION_ACCENT[input.type]
  const card = `<div style="border-left:4px solid ${accent};padding:16px 20px;background:#f9fafb;border-radius:0 8px 8px 0;margin-bottom:16px"><h2>${escapeHtml(input.title)}</h2><p>${escapeHtml(input.message)}</p></div>`
  const open = input.link ? `<a href="${escapeHtml(input.link)}">${OPEN_LINK_TEXT}</a>` : ''
  const html = shell(`${card}${open}${footerHtml(input.unsubUrl)}`)
  const text = joinText([input.title, input.message, input.link ? `${OPEN_LINK_TEXT}: ${input.link}` : '', footerText(input.unsubUrl)])
  return { html, text }
}
