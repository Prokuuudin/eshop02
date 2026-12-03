// GrinS -> Hairshop Pro client plan. Pure function, no I/O.
//
// TypeScript port of the rules approved for the one-time import of 2026-12-03 (applied to
// production with a verified plan); the meaning of every rule is unchanged:
//   create    new dormant account: card unique in GrinS and free in Pro (users and companies), not
//             revoked, not blocked in GrinS, deliverable e-mail unique in GrinS, unused in Pro and
//             not erased, name passes the charset check, does not look like a company, no digits.
//   phoneFill dormant account with an empty phone; GrinS phone is one plausible number.
//   nameFix   dormant account whose name differs from GrinS only by missing diacritics.
// Everything else is a review item (action = administrator decides; info = counted only) or a
// skip. Never touched: activated accounts, staff, companies, erased (GDPR) accounts, revoked
// cards, cards blocked in GrinS; passwords, bonus, orders, marketing settings. No e-mail sent.
import { createHash } from 'node:crypto'
import { normalizeCardNumber } from '@/lib/card-number'
import type { GrinsClientRow } from './source'

export const ACTION_CATEGORIES = [
  'CARD_IDENTITY_CONFLICT', 'BLOCKED_IN_GRINS', 'GRINS_DUPLICATE_CARD', 'PRO_CARD_NOT_IN_GRINS',
  'LINK_CARD_BY_EMAIL', 'NEW_EMAIL_HAS_OTHER_CARD', 'NEW_EMAIL_SHARED_IN_GRINS', 'NEW_CARD_HELD_BY_COMPANY',
  'NEW_COMPANY_CONFIRM_TYPE', 'NEW_NAME_HAS_DIGITS', 'NEW_NAME_ENCODING', 'DORMANT_EMAIL_CHANGE', 'DORMANT_EMAIL_ADD',
] as const
export const INFO_CATEGORIES = ['DORMANT_NAME_CHANGE', 'DORMANT_PHONE_CHANGE', 'PHONE_NOT_SINGLE_NUMBER', 'ACTIVATED_EMAIL_DIFFERS'] as const
export type ActionCategory = (typeof ACTION_CATEGORIES)[number]
export type InfoCategory = (typeof INFO_CATEGORIES)[number]
export type ReviewCategory = ActionCategory | InfoCategory
const INFO = new Set<string>(INFO_CATEGORIES)

export interface ProUser {
  id: string
  email: string
  name: string | null
  phone: string | null
  cardNumber: string | null
  platformRole: string
  superAdmin: boolean
  teamRole: string | null
  companyId: string | null
  mustChangePassword: boolean
  /** Set by GDPR erasure (lib/user-erasure.ts); either one marks the row as erased. */
  cardRecoveryEmailHash?: string | null
  cardRecoveryPhoneHash?: string | null
  sessions: number
  inviteAccepted: boolean
  inviteActive: boolean
}

export interface ProState {
  users: ProUser[]
  companyCards: string[]
  /** Normalized card numbers of every active revocation registry. */
  revokedCards: ReadonlySet<string>
  /** Lower-cased e-mails whose marketing suppression source is 'erasure' (GDPR). */
  erasureEmails: ReadonlySet<string>
}

export interface PlannedCreate { cardNumber: string; email: string; name: string; phone: string | null }
export interface PlannedPhoneFill { userId: string; cardNumber: string; expectPhone: string | null; phone: string }
export interface PlannedNameFix { userId: string; cardNumber: string; expectName: string | null; name: string }

export interface ReviewItem {
  priority: 'action' | 'info'
  category: ReviewCategory
  card: string
  proUserId?: string
  /** Free of personal data: relations and counts only. */
  note: string
}

export interface ClientPlan {
  creates: PlannedCreate[]
  phoneFills: PlannedPhoneFill[]
  nameFixes: PlannedNameFix[]
  review: ReviewItem[]
  skipped: Record<string, number>
  summary: { grinsRows: number; grinsValid: number; grinsUniqueCards: number }
  /** sha256 of the canonical operations (ids are assigned only when applying). */
  checksum: string
}

const EMAIL = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/u
const NAME_OK = /^[A-Za-zĀāČčĒēĢģĪīĶķĻļŅņŠšŪūŽžÕõÄäÖöÜüĄąĘęĖėĮįŲų0-9 .,'"’&()/+-]+$/u
// Python's \b is Unicode-aware; JavaScript's is ASCII-only even with /u, so the boundaries are
// spelled out (otherwise "OÜ" at the end of a name would never match).
const B = '(?<![\\p{L}\\p{N}_])'
const E = '(?![\\p{L}\\p{N}_])'
const COMPANY = new RegExp(
  ['SIA', 'IK', 'AS', 'PS', 'KS', 'Ltd', 'OÜ', 'UAB', 'z/s', 'ZS'].map(w => `${B}${w}${E}`).concat([`${B}Sabiedr`, '"', '„']).join('|'),
  'iu',
)

const unaccent = (s: string) => s.normalize('NFKD').replace(/[^\x00-\x7F]/gu, '')
const fold = (s: string | null) => unaccent(s ?? '').toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim()
const toks = (s: string | null) => new Set(fold(s).split(/\s+/u).filter(t => t.length > 1 && !['sia', 'ik', 'un'].includes(t)))
const lowerTrim = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()

export function isDeliverableEmail(e: string): boolean {
  return Boolean(e) && EMAIL.test(e) && !e.endsWith('@client.local') && !e.endsWith('@deleted.invalid')
}

export function cleanEmail(v: string): string | null {
  const e = lowerTrim(v)
  return isDeliverableEmail(e) ? e : null
}

export function singlePhone(v: string): string | null {
  const s = (v ?? '').trim()
  if (!s || /[,;/]|\s{2,}/u.test(s)) return null
  if (!/^\+?[\d ()-]+$/u.test(s)) return null
  const digits = s.replace(/\D/gu, '').length
  return digits >= 7 && digits <= 15 ? s : null
}

export function diacriticsOnly(grins: string, pro: string): boolean {
  if (!grins || !pro || grins === pro) return false
  const a = Array.from(grins), b = Array.from(pro)
  if (a.length !== b.length) return false
  return a.every((ch, i) => ch === b[i] || unaccent(ch) === b[i])
}

export function nameRelation(a: string | null, b: string | null): 'n/a' | 'same' | 'same-words' | 'subset' | 'partial' | 'different' {
  const ta = toks(a), tb = toks(b)
  if (!ta.size || !tb.size) return 'n/a'
  if (fold(a) === fold(b)) return 'same'
  if (ta.size === tb.size && [...ta].every(t => tb.has(t))) return 'same-words'
  const inter = [...ta].filter(t => tb.has(t)).length
  if (inter >= Math.min(ta.size, tb.size)) return 'subset'
  return inter ? 'partial' : 'different'
}

// Same test as the account merge (lib/admin-account-merge.ts): the anonymized e-mail or a recovery hash.
const isErased = (u: ProUser) => lowerTrim(u.email).endsWith('@deleted.invalid') || Boolean(u.cardRecoveryEmailHash) || Boolean(u.cardRecoveryPhoneHash)
const isActivated = (u: ProUser) => !u.mustChangePassword || u.inviteAccepted || u.sessions > 0
export const isDormant = (u: ProUser): boolean => u.platformRole === 'customer' && !u.superAdmin && !u.teamRole && !u.companyId
  && !isErased(u) && !isActivated(u)

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

const byCardNumber = <T extends { cardNumber: string }>(a: T, b: T) => Number(a.cardNumber) - Number(b.cardNumber)

export function buildClientPlan(rows: readonly GrinsClientRow[], pro: ProState): ClientPlan {
  const review: ReviewItem[] = []
  const skipped: Record<string, number> = {}
  const skip = (reason: string) => { skipped[reason] = (skipped[reason] ?? 0) + 1 }
  const rv = (category: ReviewCategory, card: string, u: ProUser | undefined, note = '') => {
    review.push({ priority: INFO.has(category) ? 'info' : 'action', category, card, ...(u && { proUserId: u.id }), note })
  }

  const byCard = new Map<string, ProUser>()
  const byEmail = new Map<string, ProUser[]>()
  for (const u of pro.users) {
    if (u.cardNumber) byCard.set(normalizeCardNumber(u.cardNumber), u)
    const key = lowerTrim(u.email)
    byEmail.set(key, [...(byEmail.get(key) ?? []), u])
  }
  const companyCards = new Set(pro.companyCards.filter(Boolean).map(normalizeCardNumber))

  // ---- GrinS rows
  const valid: Array<GrinsClientRow & { card: string }> = []
  for (const g of rows) {
    if ((g.code + g.npp + g.name).includes('˙') || g.name.includes('�')) { skip('grins: damaged record'); continue }
    if (!g.name) { skip('grins: no name'); continue }
    const card = normalizeCardNumber(g.code)
    if (!/^\d{1,6}$/u.test(card)) { skip('grins: non-numeric or too long code'); continue }
    valid.push({ ...g, card })
  }
  const cardCount = new Map<string, number>()
  const emailCount = new Map<string, number>()
  for (const g of valid) {
    cardCount.set(g.card, (cardCount.get(g.card) ?? 0) + 1)
    const e = cleanEmail(g.email)
    if (e) emailCount.set(e, (emailCount.get(e) ?? 0) + 1)
  }
  for (const g of valid) {
    const n = cardCount.get(g.card)!
    if (n > 1) rv('GRINS_DUPLICATE_CARD', g.card, byCard.get(g.card), `${n} rows in GrinS`)
  }
  const uniq = valid.filter(g => cardCount.get(g.card) === 1)

  const creates: PlannedCreate[] = [], phoneFills: PlannedPhoneFill[] = [], nameFixes: PlannedNameFix[] = []
  for (const g of uniq) {
    const card = g.card
    const u = byCard.get(card)
    const e = cleanEmail(g.email)
    const blocked = g.blocked !== 'false'
    if (pro.revokedCards.has(card)) { skip('card revoked in Pro'); continue }
    if (!u) {
      if (blocked) { rv('BLOCKED_IN_GRINS', card, undefined, 'new card, blocked in GrinS'); continue }
      if (companyCards.has(card)) { rv('NEW_CARD_HELD_BY_COMPANY', card, undefined, 'company has this card, no user'); continue }
      if (!e) { skip('new: no deliverable e-mail in GrinS' + (g.email.trim() ? ' (invalid value)' : '')); continue }
      const shared = emailCount.get(e)!
      if (shared > 1) { rv('NEW_EMAIL_SHARED_IN_GRINS', card, undefined, `e-mail on ${shared} GrinS cards`); continue }
      if (pro.erasureEmails.has(e)) { skip('new: e-mail erased (GDPR) in Pro'); continue }
      const holders = byEmail.get(e) ?? []
      if (holders.length) {
        const h = holders[0]
        if (h.cardNumber) rv('NEW_EMAIL_HAS_OTHER_CARD', card, h, `e-mail belongs to Pro card ${normalizeCardNumber(h.cardNumber)}`)
        else rv('LINK_CARD_BY_EMAIL', card, h, 'existing Pro user without card')
        continue
      }
      if (!NAME_OK.test(g.name)) { rv('NEW_NAME_ENCODING', card, undefined, 'characters outside the expected charset'); continue }
      if (COMPANY.test(g.name)) { rv('NEW_COMPANY_CONFIRM_TYPE', card, undefined, 'looks like a company; type is not in GrinS'); continue }
      if (/\d/u.test(g.name)) { rv('NEW_NAME_HAS_DIGITS', card, undefined, 'name contains digits - fix in GrinS'); continue }
      creates.push({ cardNumber: card, email: e, name: g.name, phone: singlePhone(g.phone) })
      continue
    }
    // ---- existing card
    if (blocked) { rv('BLOCKED_IN_GRINS', card, u, 'card exists in Pro'); continue }
    if (isErased(u)) { skip('pro: erased account (GDPR) - never refilled'); continue }
    const rel = nameRelation(g.name, u.name)
    if (rel === 'different' || rel === 'partial') { rv('CARD_IDENTITY_CONFLICT', card, u, `name relation: ${rel}`); continue }
    const pe = lowerTrim(u.email)
    if (!isDormant(u)) {
      if (e && e !== pe) rv('ACTIVATED_EMAIL_DIFFERS', card, u, 'activated account keeps its own data')
      continue
    }
    if (e && e !== pe) {
      const others = (byEmail.get(e) ?? []).filter(h => h.id !== u.id)
      const category = isDeliverableEmail(pe) ? 'DORMANT_EMAIL_CHANGE' : 'DORMANT_EMAIL_ADD'
      let note = (others.length ? 'e-mail already used by another Pro user' : 'e-mail free') + (u.inviteActive ? '; active invitation exists' : '')
      const shared = emailCount.get(e)!
      if (shared > 1) note += `; e-mail on ${shared} GrinS cards`
      rv(category, card, u, note)
    }
    if (!(u.phone ?? '').trim()) {
      const p = singlePhone(g.phone)
      if (p) phoneFills.push({ userId: u.id, cardNumber: card, expectPhone: u.phone, phone: p })
      else if (!['', '-'].includes(g.phone.trim())) rv('PHONE_NOT_SINGLE_NUMBER', card, u, 'Pro phone empty; GrinS value not one number')
    } else if (singlePhone(g.phone) && g.phone.replace(/\D/gu, '').slice(-8) !== (u.phone ?? '').replace(/\D/gu, '').slice(-8)) {
      rv('DORMANT_PHONE_CHANGE', card, u, 'Pro phone kept')
    }
    if (u.name !== g.name) {
      if (diacriticsOnly(g.name, u.name ?? '') && NAME_OK.test(g.name)) {
        nameFixes.push({ userId: u.id, cardNumber: card, expectName: u.name, name: g.name })
      } else if (rel === 'subset' || rel === 'same-words' || rel === 'same') {
        rv('DORMANT_NAME_CHANGE', card, u, `name relation: ${rel}`)
      }
    }
  }
  const grinsCards = new Set(cardCount.keys())
  for (const [card, u] of byCard) {
    // A revoked card is already decided; listing it would keep it in the conflicts forever.
    if (!grinsCards.has(card) && !isErased(u) && !pro.revokedCards.has(card)) rv('PRO_CARD_NOT_IN_GRINS', card, u)
  }

  const ops = { creates: creates.sort(byCardNumber), phoneFills: phoneFills.sort(byCardNumber), nameFixes: nameFixes.sort(byCardNumber) }
  return {
    ...ops,
    review,
    skipped,
    summary: { grinsRows: rows.length, grinsValid: valid.length, grinsUniqueCards: uniq.length },
    checksum: createHash('sha256').update(canonical(ops), 'utf8').digest('hex'),
  }
}
