/**
 * Saved mailings (stage 4, docs/tasks/email-marketing.md): the content of a draft (MailDraft) and
 * of a template (MailTemplate), and who may hold them.
 *
 * A draft may be unfinished: empty texts, an image block without a picture, a button without a
 * link. The schema here only bounds what is stored (structure, sizes, no control characters); the
 * complete checks run when the mailing is previewed or sent (lib/mailings/document.ts and the send
 * routes). Pure (zod only): safe in client bundles.
 */
import { z } from 'zod'
import { MAIL_CONTROL_CHARACTERS, MAIL_LIMITS, checkMailDocumentLimits } from '@/lib/mailings/document'
import { isBroadcastBannerName } from '@/lib/broadcast-banner'
import { NOTIFICATION_CHANNEL_CHOICES, NOTIFICATION_TYPES } from '@/lib/notification-eligibility'
import type { MailingCapabilities } from '@/lib/mailings/capabilities'

export const SAVED_MAIL_LIMITS = {
  name: 120,
  /** JSON of the whole content as received: a letter (64 KB), the card, the audience and attachments. */
  contentBytes: 512 * 1024,
  recipients: 500,
  email: 320,
  userId: 64,
  attachments: 3,
  attachmentName: 150,
  attachmentPath: 1024,
  attachmentBytes: 20 * 1024 * 1024,
  mimeType: 127,
  cardTitle: 150,
  cardMessage: 5000,
} as const

export const MAIL_DRAFT_STATUSES = ['draft', 'sending', 'sent', 'partial', 'unknown', 'scheduled', 'finished'] as const
export type MailDraftStatus = typeof MAIL_DRAFT_STATUSES[number]
export const MAIL_SCENARIOS = ['marketing', 'notification'] as const
export type MailScenario = typeof MAIL_SCENARIOS[number]
export const MAIL_TEMPLATE_KINDS = ['marketing', 'service'] as const
export type MailTemplateKind = typeof MAIL_TEMPLATE_KINDS[number]
/**
 * Who may hold a draft, derived by the server from its scenario and audience on every save:
 * `marketing_email` — a broadcast audience or a marketing draft without an audience yet
 * (/api/admin/broadcast: users.manage); `notify` — client accounts and service notifications
 * (/api/admin/notifications/send: platform admin, who holds every permission).
 */
export const MAIL_DRAFT_ACCESS = ['marketing_email', 'notify'] as const
export type MailDraftAccess = typeof MAIL_DRAFT_ACCESS[number]

const plainText = (max: number) => z.string().max(max, 'too_long').refine((value) => !MAIL_CONTROL_CHARACTERS.test(value), 'invalid_characters')
/** A link being typed: any text up to the link limit, checked as a link only when sending. */
const draftLink = z.string().max(MAIL_LIMITS.link, 'too_long').refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'invalid_characters')
const blockId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u, 'invalid_id')
const imageAsset = z.string().refine((value) => value === '' || isBroadcastBannerName(value), 'invalid_asset')

const inline = z.strictObject({
  text: plainText(MAIL_LIMITS.blockText),
  bold: z.literal(true).optional(),
  italic: z.literal(true).optional(),
  underline: z.literal(true).optional(),
  link: draftLink.optional(),
})
const inlines = z.array(inline).max(MAIL_LIMITS.inlines, 'too_many')

const textNode = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('paragraph'), children: inlines }),
  z.strictObject({ type: z.literal('heading'), level: z.union([z.literal(2), z.literal(3)]), children: inlines }),
  z.strictObject({ type: z.literal('list'), ordered: z.boolean(), items: z.array(inlines).max(MAIL_LIMITS.listItems, 'too_many') }),
])

const block = z.discriminatedUnion('type', [
  z.strictObject({ id: blockId, type: z.literal('text'), content: z.array(textNode).max(MAIL_LIMITS.inlines, 'too_many') }),
  z.strictObject({ id: blockId, type: z.literal('image'), asset: imageAsset, alt: plainText(MAIL_LIMITS.alt), link: draftLink.optional() }),
  z.strictObject({ id: blockId, type: z.literal('button'), label: plainText(MAIL_LIMITS.buttonLabel), link: draftLink, align: z.enum(['left', 'center']) }),
  z.strictObject({ id: blockId, type: z.literal('divider') }),
])

/** A letter as the editor holds it: the MailDocument structure and limits, possibly unfinished. */
export const draftDocumentSchema = z.strictObject({
  version: z.literal(1),
  preheader: plainText(MAIL_LIMITS.preheader).optional(),
  blocks: z.array(block).max(MAIL_LIMITS.blocks, 'too_many'),
}).superRefine(checkMailDocumentLimits)

const card = z.strictObject({
  title: plainText(SAVED_MAIL_LIMITS.cardTitle),
  message: plainText(SAVED_MAIL_LIMITS.cardMessage),
  link: draftLink,
  image: imageAsset,
})

const audience = z.strictObject({
  kind: z.enum(['marketing_all', 'manual', 'subscribers_no_account', 'segment', 'accounts']),
  segment: z.enum(['all', 'vip', 'regular', 'new', 'inactive']).optional(),
  emails: z.array(plainText(SAVED_MAIL_LIMITS.email)).max(SAVED_MAIL_LIMITS.recipients, 'too_many').optional(),
  userIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u, 'invalid_id')).max(SAVED_MAIL_LIMITS.recipients, 'too_many').optional(),
  filter: z.enum(['all', 'email', 'app', 'both', 'disabled', 'promo_email', 'promo_app']).optional(),
})
export type MailDraftAudience = z.infer<typeof audience>

/** The MediaAsset name of an uploaded file's path `/api/media/<name>` (percent-encoded or not). */
export function mediaAssetNameFromPath(path: string): string | null {
  const match = /^\/api\/media\/([^/?#]+)$/u.exec(path)
  if (!match) return null
  try {
    const name = decodeURIComponent(match[1])
    return name && !/[\u0000-\u001f\u007f/\\]/u.test(name) ? name : null
  } catch {
    return null
  }
}

const attachment = z.strictObject({
  path: z.string().max(SAVED_MAIL_LIMITS.attachmentPath, 'too_long').refine((value) => mediaAssetNameFromPath(value) !== null, 'invalid_path'),
  name: plainText(SAVED_MAIL_LIMITS.attachmentName).refine((value) => value.trim().length > 0, 'required'),
  size: z.number().int().min(0).max(SAVED_MAIL_LIMITS.attachmentBytes, 'too_large'),
  mimeType: plainText(SAVED_MAIL_LIMITS.mimeType),
})
export type MailDraftAttachment = z.infer<typeof attachment>

const notificationType = z.enum(NOTIFICATION_TYPES)

export const mailDraftContentSchema = z.strictObject({
  version: z.literal(1),
  subject: plainText(MAIL_LIMITS.subject),
  document: draftDocumentSchema,
  /** Notification type: promo for a marketing mailing, info/success/warning for a service one. */
  type: notificationType,
  channel: z.enum(NOTIFICATION_CHANNEL_CHOICES),
  /** Null until chosen, and after duplicating a mailing whose delivery is not fully known. */
  audience: audience.nullable(),
  card,
  attachments: z.array(attachment).max(SAVED_MAIL_LIMITS.attachments, 'too_many'),
})
export type MailDraftContent = z.infer<typeof mailDraftContentSchema>

/** A template holds content only: never recipients, a channel or attachments. */
export const mailTemplateContentSchema = z.strictObject({
  version: z.literal(1),
  subject: plainText(MAIL_LIMITS.subject),
  document: draftDocumentSchema,
  type: notificationType,
  card,
})
export type MailTemplateContent = z.infer<typeof mailTemplateContentSchema>

export const mailNameSchema = plainText(SAVED_MAIL_LIMITS.name)

export type SavedMailError = {
  error: 'invalid_content' | 'content_too_large'
  /** Where the problem is, e.g. `document.blocks.3.alt` or `audience.kind`. */
  path?: string
  reason?: string
  max?: number
}

type Parsed<T> = { ok: true; content: T } | ({ ok: false } & SavedMailError)

function parseWith<T>(schema: z.ZodType<T>, input: unknown): Parsed<T> {
  let size: number
  try {
    size = new TextEncoder().encode(JSON.stringify(input) ?? '').length
  } catch {
    return { ok: false, error: 'invalid_content' }
  }
  if (size > SAVED_MAIL_LIMITS.contentBytes) return { ok: false, error: 'content_too_large', max: SAVED_MAIL_LIMITS.contentBytes }
  const result = schema.safeParse(input)
  if (result.success) return { ok: true, content: result.data }
  const issue = result.error.issues[0]
  const reason = issue.code === 'too_big' ? (issue.origin === 'array' ? 'too_many' : 'too_long')
    : issue.code === 'too_small' ? 'required'
    : issue.code === 'custom' || /^[a-z_]+$/u.test(issue.message) ? issue.message
    : issue.code
  return { ok: false, error: 'invalid_content', path: issue.path.join('.'), reason }
}

/**
 * Validates a draft's content for its scenario: a service notification is never promo and goes
 * only to client accounts; a marketing mailing is always promo.
 */
export function parseMailDraftContent(scenario: MailScenario, input: unknown): Parsed<MailDraftContent> {
  const parsed = parseWith(mailDraftContentSchema, input)
  if (!parsed.ok) return parsed
  const { type, audience: chosen } = parsed.content
  if (scenario === 'notification' && type === 'promo') return { ok: false, error: 'invalid_content', path: 'type', reason: 'scenario_mismatch' }
  if (scenario === 'marketing' && type !== 'promo') return { ok: false, error: 'invalid_content', path: 'type', reason: 'scenario_mismatch' }
  if (scenario === 'notification' && chosen && chosen.kind !== 'accounts') return { ok: false, error: 'invalid_content', path: 'audience.kind', reason: 'scenario_mismatch' }
  return parsed
}

export function parseMailTemplateContent(kind: MailTemplateKind, input: unknown): Parsed<MailTemplateContent> {
  const parsed = parseWith(mailTemplateContentSchema, input)
  if (!parsed.ok) return parsed
  if ((kind === 'marketing') !== (parsed.content.type === 'promo')) return { ok: false, error: 'invalid_content', path: 'type', reason: 'kind_mismatch' }
  return parsed
}

export function mailDraftAccess(scenario: MailScenario, chosen: MailDraftAudience | null): MailDraftAccess {
  if (scenario === 'notification' || chosen?.kind === 'accounts') return 'notify'
  return 'marketing_email'
}

/**
 * The draft accesses this user holds: the same permissions the send routes check. A draft the
 * caller cannot hold is not listed and answers 404, so saved addresses and client ids are not
 * shown to staff without the right to see them.
 */
export function allowedDraftAccess(caps: MailingCapabilities): MailDraftAccess[] {
  if (!caps.canOpen) return []
  const allowed: MailDraftAccess[] = []
  if (caps.canMarketingEmail) allowed.push('marketing_email')
  if (caps.canNotify) allowed.push('notify')
  return allowed
}

/**
 * Template kinds this user may create, change or delete. Templates hold content only, so every
 * user of the centre (canOpen) reads all of them and edits marketing ones; a service template is
 * edited only by those who may send service notifications (canNotify).
 */
export function allowedTemplateKinds(caps: MailingCapabilities): MailTemplateKind[] {
  if (!caps.canOpen) return []
  return caps.canNotify ? ['marketing', 'service'] : ['marketing']
}

/** MediaAsset names of a draft's attachments: the media library refuses to delete or replace them. */
export function draftAttachmentNames(content: MailDraftContent): string[] {
  return [...new Set(content.attachments.map((item) => mediaAssetNameFromPath(item.path)).filter((name): name is string => !!name))]
}

/** The template kind of a mailing scenario, and the scenario a template starts. */
export const templateKindOfScenario = (scenario: MailScenario): MailTemplateKind => (scenario === 'marketing' ? 'marketing' : 'service')
export const scenarioOfTemplateKind = (kind: MailTemplateKind): MailScenario => (kind === 'marketing' ? 'marketing' : 'notification')

/** «Сохранить как шаблон» (stage 4c): the content only — never recipients, a channel or attachments. */
export function templateContentFromDraft(content: MailDraftContent): MailTemplateContent {
  return {
    version: 1,
    subject: content.subject,
    document: structuredClone(content.document),
    type: content.type,
    card: structuredClone(content.card),
  }
}

/**
 * A new mailing from a template (stage 4c): an independent copy of its content. It keeps no link
 * to the template, has no attachments and no audience — the admin chooses the recipients.
 */
export function draftContentFromTemplate(content: MailTemplateContent): MailDraftContent {
  return {
    version: 1,
    subject: content.subject,
    document: structuredClone(content.document),
    type: content.type,
    channel: 'both',
    audience: null,
    card: structuredClone(content.card),
    attachments: [],
  }
}

/**
 * Content of a copy (Д1): a copy of a mailing that was sent partly, whose result is unknown or
 * that is being sent carries no recipients — the admin chooses the audience again.
 */
export function duplicateDraftContent(content: MailDraftContent, status: MailDraftStatus): MailDraftContent {
  const keepAudience = status === 'draft' || status === 'sent'
  return { ...structuredClone(content), audience: keepAudience ? structuredClone(content.audience) : null }
}
