/**
 * The one renderer of mailing emails: MailDocument v1 → HTML + plain text. Used by both send
 * routes and by the admin preview (through lib/mailings/render-email.ts), so the preview is the
 * letter that is sent. Pure: no I/O, safe in client bundles.
 *
 * Email layout follows common client limits: a fluid table column of at most 600 px (a fixed
 * 600 px table inside an Outlook-only conditional comment, since Word-based Outlook ignores
 * max-width), inline styles only, absolute https images with width and alt, a table-cell button,
 * no scripts, forms, background images, flex/grid, external CSS or web fonts. Long words and links
 * wrap, so no content can widen the letter past a narrow screen. Every value from the document is
 * escaped here; the document itself is validated by lib/mailings/document.ts before it reaches
 * this function.
 */
import { escapeHtml } from '@/lib/escape-html'
import { documentPlainText, type MailBlock, type MailDocument, type MailInline, type MailTextNode } from '@/lib/mailings/document'

/** Owner-approved unsubscribe wording (2026-12-11), the same in every marketing email. */
export const UNSUBSCRIBE_LABELS = [
  'Отписаться от рекламных писем',
  'Unsubscribe from marketing emails',
  'Atteikties no reklāmas e-pastiem',
] as const
export const UNSUBSCRIBE_TEXT = UNSUBSCRIBE_LABELS.join(' / ')

export type RenderedEmail = { html: string; text: string }

export type RenderOptions = {
  /** Origin for internal links (`/lv/catalog` → `<siteUrl>/lv/catalog`); empty keeps them relative. */
  siteUrl: string
  /** Public address of an image asset. */
  assetSrc: (asset: string) => string
  /** Signed unsubscribe link of a marketing email, null for a service notification. */
  unsubUrl: string | null
  /** Colour of the top bar and buttons (notification type); default brand colour. */
  accent?: string
}

const FONT = 'font-family:Arial,Helvetica,sans-serif'
const DEFAULT_ACCENT = '#4f46e5'
const CONTENT_WIDTH = 552
const SAFE_COLOR = /^#[0-9a-f]{6}$/iu
const MAX_WIDTH = 600
// Long words, links and button labels break instead of widening the column.
const WRAP = 'overflow-wrap:anywhere;word-wrap:break-word;word-break:break-word'
const SPACER = '<tr><td style="height:16px;font-size:0;line-height:0">&nbsp;</td></tr>'

export function resolveMailLink(link: string, siteUrl: string): string {
  return link.startsWith('/') ? `${siteUrl.replace(/\/+$/u, '')}${link}` : link
}

function inlineHtml(list: MailInline[], options: RenderOptions, accent: string): string {
  return list.map((item) => {
    let html = escapeHtml(item.text).replace(/\n/gu, '<br>')
    if (item.bold) html = `<strong>${html}</strong>`
    if (item.italic) html = `<em>${html}</em>`
    if (item.underline) html = `<u>${html}</u>`
    if (item.link) html = `<a href="${escapeHtml(resolveMailLink(item.link, options.siteUrl))}" style="color:${accent};text-decoration:underline">${html}</a>`
    return html
  }).join('')
}

function textNodeHtml(node: MailTextNode, options: RenderOptions, accent: string): string {
  if (node.type === 'heading') {
    const size = node.level === 2 ? 22 : 18
    return `<h${node.level} style="margin:0 0 12px;${FONT};font-size:${size}px;line-height:1.3;font-weight:bold;color:#111827">${inlineHtml(node.children, options, accent)}</h${node.level}>`
  }
  if (node.type === 'list') {
    const tag = node.ordered ? 'ol' : 'ul'
    const items = node.items.map((item) => `<li style="margin:0 0 4px">${inlineHtml(item, options, accent)}</li>`).join('')
    // Explicit marker type: some clients and the admin preview reset list styles.
    return `<${tag} style="margin:0 0 12px;padding:0 0 0 24px;list-style-type:${node.ordered ? 'decimal' : 'disc'}">${items}</${tag}>`
  }
  return `<p style="margin:0 0 12px">${inlineHtml(node.children, options, accent) || '&nbsp;'}</p>`
}

const row = (inner: string, padding = '8px 24px'): string =>
  `<tr><td style="padding:${padding};${FONT};font-size:15px;line-height:1.6;color:#111827;${WRAP}">${inner}</td></tr>`

function blockHtml(block: MailBlock, options: RenderOptions, accent: string): string {
  if (block.type === 'text') return row(block.content.map((node) => textNodeHtml(node, options, accent)).join(''))
  if (block.type === 'image') {
    const image = `<img src="${escapeHtml(options.assetSrc(block.asset))}" alt="${escapeHtml(block.alt)}" width="${CONTENT_WIDTH}" style="display:block;width:100%;max-width:100%;height:auto;border:0;outline:none;text-decoration:none"/>`
    return row(block.link ? `<a href="${escapeHtml(resolveMailLink(block.link, options.siteUrl))}">${image}</a>` : image)
  }
  if (block.type === 'button') {
    const align = block.align === 'center' ? 'center' : 'left'
    const button = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="border-collapse:separate;max-width:100%"><tr>`
      + `<td bgcolor="${accent}" style="border-radius:6px;background:${accent}">`
      + `<a href="${escapeHtml(resolveMailLink(block.link, options.siteUrl))}" style="display:inline-block;padding:12px 24px;${FONT};font-size:15px;font-weight:bold;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:6px;${WRAP}">${escapeHtml(block.label)}</a>`
      + '</td></tr></table>'
    return row(button, '12px 24px')
  }
  return row('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid #e5e7eb;font-size:0;line-height:0;height:1px">&nbsp;</td></tr></table>', '16px 24px')
}

function footerHtml(unsubUrl: string | null): string {
  if (!unsubUrl) return SPACER
  const href = escapeHtml(unsubUrl)
  const links = UNSUBSCRIBE_LABELS.map((label) => `<a href="${href}" style="color:#6b7280">${label}</a>`).join(' / ')
  return `<tr><td style="padding:20px 24px 24px;border-top:1px solid #e5e7eb;${FONT};font-size:12px;line-height:1.5;color:#9ca3af;${WRAP}"><p style="margin:0">${links}</p></td></tr>`
}

export function renderMailDocument(doc: MailDocument, options: RenderOptions): RenderedEmail {
  const accent = options.accent && SAFE_COLOR.test(options.accent) ? options.accent : DEFAULT_ACCENT
  const topBar = options.accent && SAFE_COLOR.test(options.accent) ? `border-top:4px solid ${accent};` : ''
  const preheader = doc.preheader?.trim()
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(doc.preheader.trim())}</div>`
    : ''
  const blocks = doc.blocks.map((block) => blockHtml(block, options, accent)).join('')
  const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'
    + `<body style="margin:0;padding:0;background:#f3f4f6">${preheader}`
    + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f3f4f6"><tr><td align="center" style="padding:24px 12px">'
    // Outlook for Windows (Word engine) ignores max-width: it gets a fixed 600 px table instead.
    + `<!--[if mso]><table role="presentation" width="${MAX_WIDTH}" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td width="${MAX_WIDTH}"><![endif]-->`
    + `<div style="width:100%;max-width:${MAX_WIDTH}px;margin:0 auto">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:${MAX_WIDTH}px;margin:0 auto;table-layout:fixed;background:#ffffff;border-collapse:collapse;${topBar}">`
    + `${SPACER}${blocks}${footerHtml(options.unsubUrl)}`
    + '</table></div>'
    + '<!--[if mso]></td></tr></table><![endif]-->'
    + '</td></tr></table></body></html>'
  const text = [
    documentPlainText(doc, (link) => resolveMailLink(link, options.siteUrl)),
    options.unsubUrl ? `${UNSUBSCRIBE_TEXT}: ${options.unsubUrl}` : '',
  ].filter(Boolean).join('\n\n')
  return { html, text }
}

export function htmlByteLength(html: string): number {
  return new TextEncoder().encode(html).length
}
