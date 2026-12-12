import { describe, expect, it } from 'vitest'
import { accountBodyFromDraft, broadcastBodyFromDraft, documentForSend, draftSendOutcome, draftSendRoute } from './draft-send-model'
import type { MailDraftContent } from './saved-mail'

const doc = { version: 1 as const, preheader: '  ', blocks: [{ id: 't', type: 'text', content: [] }] }
const content = (patch: Partial<MailDraftContent> = {}): MailDraftContent => ({
  version: 1, subject: '  Subject  ', document: doc, type: 'promo', channel: 'both', audience: null,
  card: { title: ' Card ', message: ' Text ', link: '', image: '' }, attachments: [], ...patch,
} as MailDraftContent)

describe('draftSendOutcome (Д2, Д3)', () => {
  it.each([
    [{ delivered: 3, failed: 0, interrupted: false }, 'sent'],
    [{ delivered: 3, failed: 1, interrupted: false }, 'partial'],
    [{ delivered: 3, failed: 0, interrupted: true }, 'partial'],
    [{ delivered: 0, failed: 2, interrupted: false }, 'unknown'],
    [{ delivered: 0, failed: 0, interrupted: true }, 'unknown'],
    [{ delivered: 0, failed: 0, interrupted: false }, 'draft'],
  ] as const)('%j → %s', (tally, status) => {
    expect(draftSendOutcome(tally)).toBe(status)
  })
})

describe('draftSendRoute', () => {
  it('accounts go to the notifications route, broadcast audiences of a marketing draft to the broadcast', () => {
    expect(draftSendRoute('notification', { audience: { kind: 'accounts', userIds: ['u1'] } })).toBe('accounts')
    expect(draftSendRoute('marketing', { audience: { kind: 'accounts', userIds: ['u1'] } })).toBe('accounts')
    expect(draftSendRoute('marketing', { audience: { kind: 'manual', emails: [] } })).toBe('broadcast')
    expect(draftSendRoute('marketing', { audience: null })).toBeNull()
    expect(draftSendRoute('notification', { audience: { kind: 'segment', segment: 'vip' } })).toBeNull()
  })
})

describe('request bodies built from a draft', () => {
  it('drops an empty preheader and trims a filled one', () => {
    expect(documentForSend(doc)).not.toHaveProperty('preheader')
    expect(documentForSend({ ...doc, preheader: ' Hi ' }).preheader).toBe('Hi')
  })

  it('maps each broadcast audience to the body the route accepts', () => {
    expect(broadcastBodyFromDraft(content({ audience: { kind: 'segment', segment: 'all' } })).audience).toEqual({})
    expect(broadcastBodyFromDraft(content({ audience: { kind: 'segment', segment: 'vip' } })).audience).toEqual({ segment: 'vip' })
    expect(broadcastBodyFromDraft(content({ audience: { kind: 'manual', emails: ['a@example.test'] } })).audience).toEqual({ list: 'marketing_all', emails: ['a@example.test'] })
    expect(broadcastBodyFromDraft(content({ audience: { kind: 'subscribers_no_account' } }))).toMatchObject({ audience: { list: 'subscribers_no_account' }, subject: 'Subject' })
  })

  it('an account draft carries email and card only for the channels it sends', () => {
    const accounts = { kind: 'accounts' as const, userIds: ['u1'] }
    expect(accountBodyFromDraft(content({ audience: accounts, channel: 'email' }))).not.toHaveProperty('app')
    const app = accountBodyFromDraft(content({ audience: accounts, channel: 'app' }))
    expect(app).not.toHaveProperty('email')
    expect(app).toMatchObject({ userIds: ['u1'], title: 'Card', app: { title: 'Card', message: 'Text' } })
  })
})
