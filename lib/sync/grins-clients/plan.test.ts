import { describe, expect, it } from 'vitest'
import { buildClientPlan, diacriticsOnly, nameRelation, singlePhone, type ProState, type ProUser } from './plan'
import { nameFor, row } from './test-fixtures'

function user(id: string, over: Partial<ProUser> = {}): ProUser {
  return {
    id, email: `${id}@example.invalid`, name: null, phone: null, cardNumber: null, platformRole: 'customer', superAdmin: false,
    teamRole: null, companyId: null, mustChangePassword: true, sessions: 0, inviteAccepted: false, inviteActive: false, ...over,
  }
}

function pro(users: ProUser[] = [], over: Partial<ProState> = {}): ProState {
  return { users, companyCards: [], revokedCards: new Set(), erasureEmails: new Set(), ...over }
}

const categories = (p: ReturnType<typeof buildClientPlan>) => p.review.map(r => `${r.category}:${r.card}`)

describe('buildClientPlan: new cards', () => {
  it('creates a dormant account for a clean new client (card normalized, e-mail lower-cased, phone kept)', () => {
    const p = buildClientPlan([row('  0042', { name: 'Ēriks Bērziņš', email: ' Eriks@Example.invalid ', phone: '+371 2000 0001' })], pro())
    expect(p.creates).toEqual([{ cardNumber: '42', email: 'eriks@example.invalid', name: 'Ēriks Bērziņš', phone: '+371 2000 0001' }])
    expect(p.review).toEqual([])
  })

  it('never creates an account for a blocked client; an empty (NULL) flag counts as blocked', () => {
    const p = buildClientPlan([row('1', { blocked: 'true' }), row('2', { blocked: '' })], pro())
    expect(p.creates).toEqual([])
    expect(categories(p)).toEqual(['BLOCKED_IN_GRINS:1', 'BLOCKED_IN_GRINS:2'])
  })

  it('skips revoked cards and clients without a deliverable e-mail (no technical addresses)', () => {
    const p = buildClientPlan([
      row('1'), row('2', { email: '' }), row('3', { email: 'x@client.local' }), row('4', { email: 'not-an-email' }),
    ], pro([], { revokedCards: new Set(['1']) }))
    expect(p.creates).toEqual([])
    expect(p.skipped).toEqual({
      'card revoked in Pro': 1, 'new: no deliverable e-mail in GrinS': 1, 'new: no deliverable e-mail in GrinS (invalid value)': 2,
    })
  })

  it('never recreates an account for an e-mail erased under GDPR', () => {
    const p = buildClientPlan([row('5', { email: 'gone@example.invalid' })], pro([], { erasureEmails: new Set(['gone@example.invalid']) }))
    expect(p.creates).toEqual([])
    expect(p.skipped).toEqual({ 'new: e-mail erased (GDPR) in Pro': 1 })
  })

  it('sends shared e-mails, existing e-mail holders, companies and suspicious names to review', () => {
    const p = buildClientPlan([
      row('10', { email: 'same@example.invalid' }), row('11', { email: 'same@example.invalid' }),
      row('12', { email: 'holder@example.invalid' }), row('13', { email: 'carded@example.invalid' }),
      row('14', { name: 'Skaistums OÜ' }), row('15', { name: 'SIA "Salons"' }), row('16', { name: 'Anna 29123456' }),
      row('17', { name: 'Anna ☺' }), row('18'),
    ], pro([
      user('u-holder', { email: 'holder@example.invalid' }),
      user('u-carded', { email: 'carded@example.invalid', cardNumber: '999' }),
    ], { companyCards: ['18'] }))
    expect(p.creates).toEqual([])
    expect(categories(p)).toEqual([
      'NEW_EMAIL_SHARED_IN_GRINS:10', 'NEW_EMAIL_SHARED_IN_GRINS:11', 'LINK_CARD_BY_EMAIL:12', 'NEW_EMAIL_HAS_OTHER_CARD:13',
      'NEW_COMPANY_CONFIRM_TYPE:14', 'NEW_COMPANY_CONFIRM_TYPE:15', 'NEW_NAME_HAS_DIGITS:16', 'NEW_NAME_ENCODING:17',
      'NEW_CARD_HELD_BY_COMPANY:18', 'PRO_CARD_NOT_IN_GRINS:999',
    ])
  })

  it('does not list a revoked Pro card as missing from GrinS (already decided, would never resolve)', () => {
    const p = buildClientPlan([row('1')], pro([user('u-old', { cardNumber: '998' }), user('u-gone', { cardNumber: '997' })], { revokedCards: new Set(['998']) }))
    expect(categories(p)).toEqual(['PRO_CARD_NOT_IN_GRINS:997'])
  })

  it('reports duplicate GrinS cards and creates nothing for them', () => {
    const p = buildClientPlan([row('7'), row('007', { npp: '2', email: 'other@example.invalid' })], pro())
    expect(p.creates).toEqual([])
    expect(categories(p)).toEqual(['GRINS_DUPLICATE_CARD:7', 'GRINS_DUPLICATE_CARD:7'])
  })

  it('skips damaged and unusable GrinS rows', () => {
    const p = buildClientPlan([row('1', { name: 'An�a' }), row('2', { name: '' }), row('ABC'), row('1234567')], pro())
    expect(p.skipped).toEqual({ 'grins: damaged record': 1, 'grins: no name': 1, 'grins: non-numeric or too long code': 2 })
  })
})

describe('buildClientPlan: existing cards', () => {
  const dormant = (over: Partial<ProUser> = {}) => user('u1', { cardNumber: '21', name: 'Anna Berzina', email: 'anna@example.invalid', ...over })

  it('fills an empty phone and fixes missing diacritics of a dormant account', () => {
    const p = buildClientPlan([row('21', { name: 'Anna Bērziņa', email: 'anna@example.invalid', phone: '29000001' })], pro([dormant()]))
    expect(p.phoneFills).toEqual([{ userId: 'u1', cardNumber: '21', expectPhone: null, phone: '29000001' }])
    expect(p.nameFixes).toEqual([{ userId: 'u1', cardNumber: '21', expectName: 'Anna Berzina', name: 'Anna Bērziņa' }])
    expect(p.review).toEqual([])
  })

  it('never touches an activated account (password set, session or accepted invitation)', () => {
    for (const over of [{ mustChangePassword: false }, { sessions: 1 }, { inviteAccepted: true }]) {
      const p = buildClientPlan([row('21', { name: 'Anna Bērziņa', email: 'new@example.invalid', phone: '29000001' })], pro([dormant(over)]))
      expect([p.creates, p.phoneFills, p.nameFixes]).toEqual([[], [], []])
      expect(categories(p)).toEqual(['ACTIVATED_EMAIL_DIFFERS:21'])
    }
  })

  it('never refills an erased (GDPR) account, staff or company members', () => {
    const rows = [row('21', { name: 'Anna Bērziņa', phone: '29000001' })]
    for (const over of [{ email: 'anon-u1@deleted.invalid', name: null }, { cardRecoveryEmailHash: 'h' }, { cardRecoveryPhoneHash: 'h' }]) {
      expect(buildClientPlan(rows, pro([dormant(over)])).skipped).toEqual({ 'pro: erased account (GDPR) - never refilled': 1 })
    }
    for (const over of [{ superAdmin: true }, { teamRole: 'owner' }, { companyId: 'c1' }, { platformRole: 'admin' }]) {
      const p = buildClientPlan(rows, pro([dormant(over)]))
      expect([p.phoneFills, p.nameFixes]).toEqual([[], []])
    }
  })

  it('does not change e-mails: a different or missing e-mail is a review item', () => {
    const change = buildClientPlan([row('21', { name: 'Anna Berzina', email: 'other@example.invalid' })], pro([dormant()]))
    expect(change.review.map(r => [r.category, r.note])).toEqual([['DORMANT_EMAIL_CHANGE', 'e-mail free']])
    const add = buildClientPlan([row('21', { name: 'Anna Berzina', email: 'anna2@example.invalid' })],
      pro([dormant({ email: 'c21@client.local' }), user('u2', { email: 'anna2@example.invalid' })]))
    expect(add.review.map(r => [r.category, r.note])).toEqual([['DORMANT_EMAIL_ADD', 'e-mail already used by another Pro user']])
  })

  it('flags a different person on the card and blocked existing cards without changing them', () => {
    const p = buildClientPlan([row('21', { name: 'Jānis Kalniņš' }), row('22', { blocked: 'true' })],
      pro([dormant(), user('u2', { cardNumber: '22', name: nameFor('22') })]))
    expect(categories(p)).toEqual(['CARD_IDENTITY_CONFLICT:21', 'BLOCKED_IN_GRINS:22'])
    expect([p.phoneFills, p.nameFixes]).toEqual([[], []])
  })

  it('keeps an existing phone and an e-mail match is not a conflict', () => {
    const p = buildClientPlan([row('21', { name: 'Anna Berzina', email: 'ANNA@example.invalid', phone: '29999999' })],
      pro([dormant({ phone: '+371 20000000' })]))
    expect(p.phoneFills).toEqual([])
    expect(categories(p)).toEqual(['DORMANT_PHONE_CHANGE:21'])
  })

  it('is idempotent: a second plan on the applied result has no operations', () => {
    const rows = [row('21', { name: 'Anna Bērziņa', email: 'anna@example.invalid', phone: '29000001' }), row('30')]
    const first = buildClientPlan(rows, pro([dormant()]))
    const after = pro([
      dormant({ name: 'Anna Bērziņa', phone: '29000001' }),
      user('new', { cardNumber: '30', email: 'k30@example.invalid', name: nameFor('30') }),
    ])
    const second = buildClientPlan(rows, after)
    expect([first.creates.length, first.phoneFills.length, first.nameFixes.length]).toEqual([1, 1, 1])
    expect([second.creates, second.phoneFills, second.nameFixes]).toEqual([[], [], []])
    expect(second.checksum).not.toBe(first.checksum)
  })
})

describe('rule helpers', () => {
  it('accepts exactly one plausible phone number', () => {
    expect(singlePhone(' +371 (2) 000-0000 ')).toBe('+371 (2) 000-0000')
    for (const v of ['', '123456', '2000 0000, 2000 0001', '2000/0001', 'tel 20000000', '2000  0000', '1234567890123456']) {
      expect(singlePhone(v)).toBeNull()
    }
  })

  it('recognises diacritics-only differences', () => {
    expect(diacriticsOnly('Žanna Ozoliņa', 'Zanna Ozolina')).toBe(true)
    expect(diacriticsOnly('Žanna Ozoliņa', 'Zanna Ozolins')).toBe(false)
    expect(diacriticsOnly('Anna', 'Anna')).toBe(false)
  })

  it('relates names by words', () => {
    expect(nameRelation('Anna Bērziņa', 'anna berzina')).toBe('same')
    expect(nameRelation('Bērziņa Anna', 'Anna Berzina')).toBe('same-words')
    expect(nameRelation('Anna Bērziņa-Kalna', 'Anna Berzina')).toBe('subset')
    expect(nameRelation('Anna Kalna', 'Anna Berzina')).toBe('partial')
    expect(nameRelation('Jānis Kalniņš', 'Anna Berzina')).toBe('different')
  })
})
