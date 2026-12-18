/**
 * MailDocument v1: the only stored form of a mailing's content (stage 3, docs/tasks/email-marketing.md).
 * A versioned JSON document of blocks — text, image, button, divider — validated by one strict
 * schema on the client (hint) and on the server (decision). No HTML, JavaScript or CSS is ever
 * accepted: the email HTML is produced only by lib/mailings/render-document.ts.
 *
 * Pure (zod only): safe in client bundles. Image assets are checked against the database on the
 * server (lib/mailings/document-assets.ts).
 */
import { z } from 'zod'
import { BROADCAST_BANNER_ALT_MAX_LENGTH, BROADCAST_BANNER_URL_MAX_LENGTH, isBroadcastBannerName } from '@/lib/broadcast-banner'

/** Owner-approved limits (2026-12-11). Exceeding one is an error, content is never cut down. */
export const MAIL_LIMITS = {
  subject: 150,
  preheader: 150,
  documentBytes: 64 * 1024,
  blocks: 40,
  images: 10,
  buttons: 10,
  blockText: 5000,
  documentText: 20_000,
  heading: 200,
  listItem: 500,
  listItems: 50,
  inlines: 500,
  link: BROADCAST_BANNER_URL_MAX_LENGTH,
  alt: BROADCAST_BANNER_ALT_MAX_LENGTH,
  buttonLabel: 80,
  /** Final HTML of one letter, personalisation and the unsubscribe footer included (Gmail clips ≈ 102 KB). */
  renderedHtmlBytes: 90 * 1024,
} as const

// Control characters other than tab and line feed are refused (not stripped silently).
export const MAIL_CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f]/u
const CONTROL = MAIL_CONTROL_CHARACTERS

/**
 * A link in a mailing: an internal path of the shop (`/lv/catalog`, made absolute when rendered)
 * or an absolute https URL without credentials. Anything else (javascript:, data:, http:,
 * protocol-relative, mailto:) is refused.
 */
export function isMailLink(value: string): boolean {
  if (!value || value.length > MAIL_LIMITS.link || CONTROL.test(value) || /[\s\\]/u.test(value)) return false
  if (value.startsWith('/')) return !value.startsWith('//')
  if (!/^https:\/\//iu.test(value)) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}

const plainText = (max: number) => z.string().max(max, 'too_long').refine((value) => !CONTROL.test(value), 'invalid_characters')
const link = z.string().refine(isMailLink, 'invalid_link')
const blockId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u, 'invalid_id')

const inline = z.strictObject({
  text: plainText(MAIL_LIMITS.blockText).min(1, 'required'),
  bold: z.literal(true).optional(),
  italic: z.literal(true).optional(),
  underline: z.literal(true).optional(),
  link: link.optional(),
})
const inlines = z.array(inline).max(MAIL_LIMITS.inlines, 'too_many')

const textNode = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('paragraph'), children: inlines }),
  z.strictObject({ type: z.literal('heading'), level: z.union([z.literal(2), z.literal(3)]), children: inlines }),
  z.strictObject({ type: z.literal('list'), ordered: z.boolean(), items: z.array(inlines).min(1, 'required').max(MAIL_LIMITS.listItems, 'too_many') }),
])

const block = z.discriminatedUnion('type', [
  z.strictObject({ id: blockId, type: z.literal('text'), content: z.array(textNode).min(1, 'required').max(MAIL_LIMITS.inlines, 'too_many') }),
  z.strictObject({
    id: blockId,
    type: z.literal('image'),
    asset: z.string().refine(isBroadcastBannerName, 'invalid_asset'),
    // Optional: empty marks a decorative image (the editor fills in the subject by default).
    alt: plainText(MAIL_LIMITS.alt),
    link: link.optional(),
  }),
  z.strictObject({
    id: blockId,
    type: z.literal('button'),
    label: plainText(MAIL_LIMITS.buttonLabel).refine((value) => value.trim().length > 0, 'required'),
    link,
    align: z.enum(['left', 'center']),
  }),
  z.strictObject({ id: blockId, type: z.literal('divider') }),
])

const inlinesLength = (list: { text: string }[]): number => list.reduce((sum, item) => sum + item.text.length, 0)

const mailDocumentShape = z.strictObject({
  version: z.literal(1),
  preheader: plainText(MAIL_LIMITS.preheader).optional(),
  blocks: z.array(block).min(1, 'required').max(MAIL_LIMITS.blocks, 'too_many'),
})

/**
 * The limits that span blocks (unique ids, image and button counts, text lengths). Shared with
 * the lenient schema of saved drafts (lib/mailings/saved-mail.ts): a draft may be unfinished but
 * never larger than a letter may be.
 */
export function checkMailDocumentLimits(doc: z.infer<typeof mailDocumentShape>, ctx: z.RefinementCtx): void {
  const ids = new Set<string>()
  let images = 0
  let buttons = 0
  let total = 0
  doc.blocks.forEach((b, index) => {
    if (ids.has(b.id)) ctx.addIssue({ code: 'custom', message: 'duplicate_id', path: ['blocks', index, 'id'] })
    ids.add(b.id)
    if (b.type === 'image') images += 1
    if (b.type === 'button') buttons += 1
    if (b.type !== 'text') return
    let blockText = 0
    b.content.forEach((node, nodeIndex) => {
      if (node.type === 'list') {
        node.items.forEach((item, itemIndex) => {
          const length = inlinesLength(item)
          if (length > MAIL_LIMITS.listItem) ctx.addIssue({ code: 'custom', message: 'too_long', path: ['blocks', index, 'content', nodeIndex, 'items', itemIndex] })
          blockText += length
        })
        return
      }
      const length = inlinesLength(node.children)
      if (node.type === 'heading' && length > MAIL_LIMITS.heading) ctx.addIssue({ code: 'custom', message: 'too_long', path: ['blocks', index, 'content', nodeIndex] })
      blockText += length
    })
    if (blockText > MAIL_LIMITS.blockText) ctx.addIssue({ code: 'custom', message: 'too_long', path: ['blocks', index] })
    total += blockText
  })
  if (images > MAIL_LIMITS.images) ctx.addIssue({ code: 'custom', message: 'too_many_images', path: ['blocks'] })
  if (buttons > MAIL_LIMITS.buttons) ctx.addIssue({ code: 'custom', message: 'too_many_buttons', path: ['blocks'] })
  if (total > MAIL_LIMITS.documentText) ctx.addIssue({ code: 'custom', message: 'too_long', path: ['blocks'] })
}

export const mailDocumentSchema = mailDocumentShape.superRefine(checkMailDocumentLimits)

export type MailDocument = z.infer<typeof mailDocumentSchema>
export type MailBlock = MailDocument['blocks'][number]
export type MailTextNode = Extract<MailBlock, { type: 'text' }>['content'][number]
export type MailInline = z.infer<typeof inline>

export type MailDocumentError = {
  error: 'invalid_document' | 'document_too_large'
  /** Where the problem is, e.g. `blocks.3.alt`, for a hint in the form. */
  path?: string
  /** What is wrong: too_long, too_many, required, invalid_link, invalid_asset, … */
  reason?: string
  max?: number
}

/** What one schema issue means for a form: where it is and the reason code. */
function documentIssue(issue: z.core.$ZodIssue): MailDocumentError {
  const reason = issue.code === 'too_big' ? (issue.origin === 'array' ? 'too_many' : 'too_long')
    : issue.code === 'too_small' ? 'required'
    : issue.code === 'custom' || /^[a-z_]+$/u.test(issue.message) ? issue.message
    : issue.code
  return { error: 'invalid_document', path: issue.path.join('.'), reason }
}

/**
 * Every problem of an untrusted document, in the order the schema reports them; empty when it is
 * valid. The size is checked first, on the JSON as received.
 */
export function mailDocumentProblems(input: unknown): MailDocumentError[] {
  const parsed = checkMailDocument(input)
  return 'doc' in parsed ? [] : parsed.problems
}

function checkMailDocument(input: unknown): { doc: MailDocument } | { problems: MailDocumentError[] } {
  let size: number
  try {
    size = new TextEncoder().encode(JSON.stringify(input) ?? '').length
  } catch {
    return { problems: [{ error: 'invalid_document' }] }
  }
  if (size > MAIL_LIMITS.documentBytes) return { problems: [{ error: 'document_too_large', max: MAIL_LIMITS.documentBytes }] }
  const result = mailDocumentSchema.safeParse(input)
  return result.success ? { doc: result.data } : { problems: result.error.issues.map(documentIssue) }
}

/** Validates an untrusted document; a refusal names the first problem. */
export function parseMailDocument(input: unknown): { ok: true; doc: MailDocument } | ({ ok: false } & MailDocumentError) {
  const parsed = checkMailDocument(input)
  return 'doc' in parsed ? { ok: true, doc: parsed.doc } : { ok: false, ...parsed.problems[0] }
}

type LinkResolver = (link: string) => string

/**
 * Plain text of the document's own content (no footer). `resolve` turns links into what the
 * letter shows (absolute URLs when sending); by default they stay as written.
 */
export function documentPlainText(doc: MailDocument, resolve: LinkResolver = (value) => value): string {
  const inlineText = (list: MailInline[]): string => list.map((item) => {
    if (!item.link) return item.text
    const target = resolve(item.link)
    return target === item.text ? item.text : `${item.text} (${target})`
  }).join('')
  return doc.blocks.map((b) => {
    if (b.type === 'text') {
      return b.content.map((node) => node.type === 'list'
        ? node.items.map((item, i) => `${node.ordered ? `${i + 1}.` : '-'} ${inlineText(item)}`).join('\n')
        : inlineText(node.children)).join('\n\n')
    }
    if (b.type === 'image') return [b.alt, b.link ? resolve(b.link) : ''].filter(Boolean).join('\n\n')
    if (b.type === 'button') return `${b.label}: ${resolve(b.link)}`
    return '----------'
  }).filter(Boolean).join('\n\n')
}

/** Text a reader sees (no links, images or dividers): empty means the letter says nothing. */
export function documentHasText(doc: MailDocument): boolean {
  return doc.blocks.some((b) => b.type === 'text' && b.content.some((node) =>
    (node.type === 'list' ? node.items.flat() : node.children).some((item) => item.text.trim().length > 0)))
}

export function documentImageAssets(doc: MailDocument): string[] {
  return [...new Set(doc.blocks.flatMap((b) => (b.type === 'image' ? [b.asset] : [])))]
}

/**
 * Personalisation: `{first_name}` `{last_name}` `{email}` in preheader and text (never in links, labels or
 * alt). Values are inserted as text; the renderer escapes them like the rest of the text.
 */
export function applyDocumentVars(doc: MailDocument, vars: Record<string, string>): MailDocument {
  const mapInlines = (list: MailInline[]): MailInline[] => list.map((item) => ({ ...item, text: renderVars(item.text, vars) }))
  return {
    ...doc,
    ...(doc.preheader === undefined ? {} : { preheader: renderVars(doc.preheader, vars) }),
    blocks: doc.blocks.map((b) => b.type !== 'text' ? b : {
      ...b,
      content: b.content.map((node) => node.type === 'list'
        ? { ...node, items: node.items.map(mapInlines) }
        : { ...node, children: mapInlines(node.children) }),
    }),
  }
}

/**
 * Personalisation values of a client account: the account name split as the broadcast audience
 * splits it when an order contact has no name (first word, the rest), and the address.
 */
export function accountMailVars(name: string | null | undefined, email: string): Record<string, string> {
  const full = (name ?? '').trim().replace(/\s+/gu, ' ')
  const space = full.indexOf(' ')
  return { first_name: space < 0 ? full : full.slice(0, space), last_name: space < 0 ? '' : full.slice(space + 1), email }
}

/** Replaces {name} placeholders; unknown placeholders stay as written. */
export function renderVars(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, key: string) => Object.hasOwn(vars, key) ? vars[key] : placeholder)
}

const paragraphs = (text: string): MailTextNode[] =>
  text.split(/\n{2,}/u).map((part) => part.trim()).filter(Boolean).map((part) => ({ type: 'paragraph', children: [{ text: part }] }))

/**
 * A request in the old form (plain text body, optional banner) as a document: paragraphs split at
 * blank lines (single line breaks kept), the banner as an image after the text. Same content as
 * before; the old fields stay accepted during the transition.
 */
export function legacyBroadcastDocument(body: string, banner: { asset: string; alt: string; link: string } | null): MailDocument {
  const blocks: MailBlock[] = [{ id: 'text', type: 'text', content: paragraphs(body) }]
  if (banner) blocks.push({ id: 'banner', type: 'image', asset: banner.asset, alt: banner.alt, ...(banner.link ? { link: banner.link } : {}) })
  return { version: 1, blocks }
}

/** An old-form notification email: title as a heading, the message, the link as a button. */
export function legacyNotificationDocument(title: string, message: string, link: string | null, openLabel: string): MailDocument {
  const blocks: MailBlock[] = [{ id: 'text', type: 'text', content: [{ type: 'heading', level: 2, children: [{ text: title }] }, ...paragraphs(message)] }]
  if (link) blocks.push({ id: 'open', type: 'button', label: openLabel, link, align: 'left' })
  return { version: 1, blocks }
}
