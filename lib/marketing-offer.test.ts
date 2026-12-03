import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// In-memory User / KeyValueSetting / AuditLog: the prompt state, consent, sign-ups and opt-outs
// all live there, so the rules are exercised end to end without a database.
type User = { id: string; email: string; platformRole: string; mustChangePassword: boolean; marketingConsent: boolean; marketingConsentAt: Date | null }
const h = vi.hoisted(() => ({
  users: new Map<string, User>(),
  kv: new Map<string, unknown>(),
  audit: [] as Array<{ action: string; entityType: string; entityId: string; after?: unknown }>,
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/mailer', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/server-audit', () => ({
  appendServerAudit: vi.fn(async (_tx: unknown, _req: unknown, _actor: unknown, input: { action: string; entityType: string; entityId: string; after?: unknown }) => {
    h.audit.push(input)
  }),
}))
vi.mock('@/lib/prisma', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
  type KeyWhere = { key?: string | { in?: string[]; startsWith?: string }; value?: { equals: unknown } }
  const keyMatches = (key: string, where: KeyWhere) => {
    const k = where.key
    if (typeof k === 'string') return k === key
    if (k?.in) return k.in.includes(key)
    if (k?.startsWith) return key.startsWith(k.startsWith)
    return true
  }
  const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const db = {
    keyValueSetting: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        await tick()
        return h.kv.has(where.key) ? { key: where.key, value: structuredClone(h.kv.get(where.key)) } : null
      },
      findMany: async ({ where }: { where: KeyWhere }) => {
        await tick()
        return [...h.kv.entries()].filter(([key]) => keyMatches(key, where)).map(([key, value]) => ({ key, value: structuredClone(value) }))
      },
      create: async ({ data }: { data: { key: string; value: unknown } }) => {
        await tick()
        if (h.kv.has(data.key)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
        h.kv.set(data.key, structuredClone(data.value))
        return data
      },
      updateMany: async ({ where, data }: { where: KeyWhere; data: { value: unknown } }) => {
        await tick()
        const key = where.key as string
        if (!h.kv.has(key)) return { count: 0 }
        if (where.value && JSON.stringify(h.kv.get(key)) !== JSON.stringify(where.value.equals)) return { count: 0 }
        h.kv.set(key, structuredClone(data.value))
        return { count: 1 }
      },
      upsert: async ({ where, create, update }: { where: { key: string }; create: { value: unknown }; update: { value?: unknown } }) => {
        await tick()
        h.kv.set(where.key, structuredClone(h.kv.has(where.key) ? update.value ?? h.kv.get(where.key) : create.value))
        return {}
      },
      deleteMany: async ({ where }: { where: KeyWhere }) => {
        let count = 0
        for (const key of [...h.kv.keys()]) if (keyMatches(key, where)) { h.kv.delete(key); count += 1 }
        return { count }
      },
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        await tick()
        const user = h.users.get(where.id)
        return user ? { ...user } : null
      },
      findFirst: async ({ where }: { where: { email: { equals: string }; marketingConsent?: boolean } }) =>
        [...h.users.values()].find((u) => sameEmail(u.email, where.email.equals) && (where.marketingConsent === undefined || u.marketingConsent === where.marketingConsent)) ?? null,
      findMany: async ({ where }: { where: { email: { equals: string } } }) =>
        [...h.users.values()].filter((u) => sameEmail(u.email, where.email.equals)).map((u) => ({ id: u.id })),
      update: async ({ where, data }: { where: { id: string }; data: Partial<User> }) => {
        const user = h.users.get(where.id)!
        Object.assign(user, data)
        return { ...user }
      },
      updateMany: async ({ where, data }: { where: { email: { equals: string }; marketingConsent?: boolean }; data: Partial<User> }) => {
        let count = 0
        for (const user of h.users.values()) {
          if (sameEmail(user.email, where.email.equals) && (where.marketingConsent === undefined || user.marketingConsent === where.marketingConsent)) {
            Object.assign(user, data)
            count += 1
          }
        }
        return { count }
      },
    },
    auditLog: {
      findFirst: async ({ where }: { where: { entityType: string; entityId: string; action: string } }) =>
        h.audit.find((a) => a.entityType === where.entityType && a.entityId === where.entityId && a.action === where.action) ?? null,
    },
    $queryRaw: async () => [{ id: 'locked' }],
  }
  return { prisma: { ...db, $transaction: async (run: (tx: typeof db) => Promise<unknown>) => run(db) } }
})

import {
  acceptMarketingOffer,
  claimMarketingOffer,
  declineMarketingOffer,
  decideMarketingOffer,
  getMarketingOfferKind,
  isPromptableAccount,
  MARKETING_OFFER_BANNER_INTERVAL_MS,
  MARKETING_OFFER_NEXT_VISIT_MS,
  type MarketingOfferInputs,
} from '@/lib/marketing-offer'
import { unsubscribeFromMarketing, withdrawMarketingConsent, requestNewsletterSignup } from '@/lib/newsletter-store'
import type { ServerUser } from '@/lib/server-auth'
import { prisma } from '@/lib/prisma'

const T0 = new Date('2026-12-04T09:00:00.000Z')
const at = (ms: number) => new Date(T0.getTime() + ms)
const MIN = 60 * 1000
const DAY = 24 * 60 * MIN
const EMAIL = 'master@example.test'
const OFFER = 'marketing:offer:u1'
const actor = { id: 'u1', email: EMAIL, platformRole: 'customer', mustChangePassword: false } as ServerUser
const request = () => new NextRequest('http://localhost/api/marketing-offer', { method: 'POST' })
const kind = (now: Date) => getMarketingOfferKind(actor, now)
const user = () => h.users.get('u1')!

beforeEach(() => {
  h.users.clear()
  h.kv.clear()
  h.audit.length = 0
  h.users.set('u1', { id: 'u1', email: EMAIL, platformRole: 'customer', mustChangePassword: false, marketingConsent: false, marketingConsentAt: null })
})

describe('decideMarketingOffer', () => {
  const base: MarketingOfferInputs = {
    promptable: true, marketingConsent: false, optedOut: false, subscribed: false,
    pendingConfirmation: false, withdrewEarlier: false, record: {},
  }
  it.each([
    ['nothing yet', {}, 'modal'],
    ['marketing consent', { marketingConsent: true }, null],
    ['an active newsletter sign-up', { subscribed: true }, null],
    ['an unconfirmed double opt-in request', { pendingConfirmation: true }, null],
    ['any opt-out (unsubscribed or admin block)', { optedOut: true }, null],
    ['an explicit "no, thanks"', { record: { declinedAt: T0.toISOString() } }, null],
    ['consent withdrawn in the account earlier', { withdrewEarlier: true }, null],
    ['staff, onboarding or synthetic address', { promptable: false }, null],
    ['modal closed in this visit', { record: { modalShownAt: at(-5 * MIN).toISOString() } }, null],
    ['modal closed on an earlier visit', { record: { modalShownAt: at(-MARKETING_OFFER_NEXT_VISIT_MS).toISOString() } }, 'banner'],
    ['banner shown 6 days ago', { record: { modalShownAt: at(-30 * DAY).toISOString(), bannerShownAt: at(-6 * DAY).toISOString() } }, null],
    ['banner shown 7 days ago', { record: { modalShownAt: at(-30 * DAY).toISOString(), bannerShownAt: at(-MARKETING_OFFER_BANNER_INTERVAL_MS).toISOString() } }, 'banner'],
  ] as const)('%s -> %s', (_label, patch, expected) => {
    expect(decideMarketingOffer({ ...base, ...patch } as MarketingOfferInputs, T0)).toBe(expected)
  })

  it('only active customer accounts with a real address are prompted', () => {
    const ok = { email: EMAIL, platformRole: 'customer', mustChangePassword: false }
    expect(isPromptableAccount(ok)).toBe(true)
    expect(isPromptableAccount({ ...ok, platformRole: 'admin' })).toBe(false)
    expect(isPromptableAccount({ ...ok, mustChangePassword: true })).toBe(false)
    expect(isPromptableAccount({ ...ok, email: '12345@client.local' })).toBe(false)
    expect(isPromptableAccount({ ...ok, email: 'x@deleted.invalid' })).toBe(false)
  })
})

describe('subscribe prompt lifecycle (server state)', () => {
  it('modal once: recorded before display, so closing the browser does not bring it back', async () => {
    expect(await kind(T0)).toBe('modal')
    expect(await claimMarketingOffer('u1', 'modal', T0)).toBe(true)
    // Same visit (other pages, other tabs): nothing.
    expect(await kind(at(5 * MIN))).toBe(null)
    // Next visit, any device: the banner, never the modal again.
    expect(await kind(at(2 * 60 * MIN))).toBe('banner')
    expect(await claimMarketingOffer('u1', 'modal', at(2 * 60 * MIN))).toBe(false)
  })

  it('banner at most once in 7 days while there is no decision', async () => {
    await claimMarketingOffer('u1', 'modal', T0)
    expect(await claimMarketingOffer('u1', 'banner', at(DAY))).toBe(true)
    expect(await kind(at(DAY + 6 * DAY))).toBe(null)
    expect(await claimMarketingOffer('u1', 'banner', at(DAY + 6 * DAY))).toBe(false)
    expect(await kind(at(DAY + 7 * DAY))).toBe('banner')
  })

  it('several tabs at once: exactly one shows the modal, then exactly one the banner', async () => {
    const modal = await Promise.all([1, 2, 3].map(() => claimMarketingOffer('u1', 'modal', T0)))
    expect(modal.filter(Boolean)).toHaveLength(1)
    const banner = await Promise.all([1, 2, 3].map(() => claimMarketingOffer('u1', 'banner', at(DAY))))
    expect(banner.filter(Boolean)).toHaveLength(1)
  })

  it('"no, thanks" ends the prompts but changes neither consent nor the opt-out list', async () => {
    await claimMarketingOffer('u1', 'modal', T0)
    await declineMarketingOffer('u1', 'modal')
    expect(await kind(at(30 * DAY))).toBe(null)
    expect(user().marketingConsent).toBe(false)
    expect([...h.kv.keys()].some((key) => key.startsWith('marketing:optout:'))).toBe(false)
    expect(h.kv.get(OFFER)).toMatchObject({ declinedVia: 'modal', modalShownAt: T0.toISOString() })
  })

  it('a pending double opt-in request pauses the prompts until it expires', async () => {
    await requestNewsletterSignup(EMAIL, T0, 'footer')
    expect(await kind(T0)).toBe(null)
    expect(await kind(at(49 * 60 * MIN))).toBe('modal')
  })

  it('withdrawing consent in the account stops the prompts (also before this feature: audit log)', async () => {
    h.audit.push({ action: 'marketing_consent.withdrawn', entityType: 'user', entityId: 'u1' })
    expect(await kind(T0)).toBe(null)
    h.audit.length = 0
    expect(await kind(T0)).toBe('modal')
    await withdrawMarketingConsent(prisma as never, { id: 'u1', email: EMAIL }, { request: request(), actor, source: 'account' })
    expect(await kind(T0)).toBe(null)
    expect(h.kv.get(OFFER)).toMatchObject({ declinedVia: 'account' })
  })

  it('unsubscribed or blocked addresses are never prompted', async () => {
    await unsubscribeFromMarketing(EMAIL)
    expect(await kind(T0)).toBe(null)
  })
})

describe('acceptMarketingOffer', () => {
  it('grants consent for the account address, audited with the prompt as source and the text version', async () => {
    expect(await acceptMarketingOffer(request(), actor, 'banner')).toBe('subscribed')
    expect(user().marketingConsent).toBe(true)
    expect(user().marketingConsentAt).toBeInstanceOf(Date)
    expect(h.audit).toContainEqual(expect.objectContaining({
      action: 'marketing_consent.granted', entityId: 'u1',
      after: { source: 'banner', textVersion: '2026-12-03', liftedOptOut: false },
    }))
    expect(await kind(T0)).toBe(null)
  })

  it('is idempotent across tabs', async () => {
    expect(await acceptMarketingOffer(request(), actor, 'modal')).toBe('subscribed')
    expect(await acceptMarketingOffer(request(), actor, 'modal')).toBe('already_subscribed')
    expect(h.audit.filter((a) => a.action === 'marketing_consent.granted')).toHaveLength(1)
  })

  it.each(['self_service', 'admin', 'erasure'])('a stale tab cannot bring consent back over an opt-out (%s)', async (source) => {
    await claimMarketingOffer('u1', 'modal', T0)
    h.kv.set(`marketing:optout:${EMAIL}`, { email: EMAIL, optedOutAt: T0.toISOString(), source })
    expect(await acceptMarketingOffer(request(), actor, 'modal')).toBe('blocked')
    expect(user().marketingConsent).toBe(false)
    expect(h.kv.has(`marketing:optout:${EMAIL}`)).toBe(true)
    expect(h.audit).toHaveLength(0)
  })

  it.each(['modal', 'banner'] as const)('a prompt left open after "no, thanks" in another tab cannot grant consent (%s)', async (via) => {
    await claimMarketingOffer('u1', 'modal', T0)
    await declineMarketingOffer('u1', via)
    expect(await acceptMarketingOffer(request(), actor, 'modal')).toBe('blocked')
    expect(user().marketingConsent).toBe(false)
  })

  it('a prompt left open after withdrawing in the account cannot bring consent back; every account with the address stops prompting', async () => {
    h.users.set('u2', { id: 'u2', email: EMAIL.toUpperCase(), platformRole: 'customer', mustChangePassword: false, marketingConsent: false, marketingConsentAt: null })
    await claimMarketingOffer('u1', 'modal', T0)
    expect(await acceptMarketingOffer(request(), actor, 'modal')).toBe('subscribed')
    await withdrawMarketingConsent(prisma as never, { id: 'u1', email: EMAIL }, { request: request(), actor, source: 'account' })
    expect(await acceptMarketingOffer(request(), actor, 'modal')).toBe('blocked')
    expect(user().marketingConsent).toBe(false)
    expect(await getMarketingOfferKind({ ...actor, id: 'u2' }, T0)).toBe(null)
  })

  it('staff and onboarding accounts cannot use it', async () => {
    user().platformRole = 'admin'
    expect(await acceptMarketingOffer(request(), actor, 'modal')).toBe('unavailable')
    expect(user().marketingConsent).toBe(false)
  })
})
