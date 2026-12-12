/**
 * The test letter of stage 5c: the letter of the current editor, rendered by the one document
 * renderer as the scenario would render it, with synthetic personalisation, «[Тест]» in the
 * subject and, for a marketing letter, the usual footer pointing to an informational page of the
 * shop instead of a signed customer unsubscribe link. No List-Unsubscribe header is formed.
 * Pure: no I/O, used by the test route, the Mailpit check and tests.
 */
import { NOTIFICATION_ACCENT } from '@/lib/mailings/render-email'
import { MAIL_LIMITS, accountMailVars, applyDocumentVars, renderVars, type MailDocument } from '@/lib/mailings/document'
import { htmlByteLength, renderMailDocument, type RenderedEmail } from '@/lib/mailings/render-document'
import type { NotificationType } from '@/lib/notification-eligibility'

/** Test letters per operator and per allowlisted address in one window, and the recent list size. */
export const TEST_SEND_LIMITS = { windowMs: 15 * 60 * 1000, perOperator: 5, perAddress: 3, recent: 20 } as const
export const TEST_SUBJECT_PREFIX = '[Тест] '
/** Personalisation of every test letter: never a real customer's data. */
export const TEST_LETTER_VARS = accountMailVars('Anna Test', 'recipient@example.test')
/** Informational page linked from the footer of a marketing test letter: no token, no mutation. */
export const TEST_FOOTER_PATH = '/lv/privacy'

export type TestLetter = RenderedEmail & { subject: string }
export type TestLetterError = 'rendered_too_large'

export function buildTestLetter(input: {
  subject: string
  doc: MailDocument
  type: NotificationType
  accountPromo?: boolean
  siteUrl: string
  assetSrc: (asset: string) => string
}): { ok: true; letter: TestLetter } | { ok: false; error: TestLetterError } {
  const marketing = input.type === 'promo'
  const footer = marketing ? new URL(TEST_FOOTER_PATH, input.siteUrl).href : null
  const letter = renderMailDocument(applyDocumentVars(input.doc, TEST_LETTER_VARS), {
    siteUrl: input.siteUrl,
    assetSrc: input.assetSrc,
    unsubUrl: footer,
    // Account promo uses the same accent as the notification route.
    accent: !marketing || input.accountPromo ? NOTIFICATION_ACCENT[input.type] : undefined,
  })
  if (htmlByteLength(letter.html) > MAIL_LIMITS.renderedHtmlBytes) return { ok: false, error: 'rendered_too_large' }
  return { ok: true, letter: { ...letter, subject: TEST_SUBJECT_PREFIX + renderVars(input.subject, TEST_LETTER_VARS) } }
}
