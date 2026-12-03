import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { invitationFindMock, userFindMock, rateLimitMock, transactionMock, hashPasswordMock, createSessionMock, settingMock } = vi.hoisted(() => ({
  settingMock: vi.fn(),
  invitationFindMock: vi.fn(),
  userFindMock: vi.fn(),
  rateLimitMock: vi.fn(),
  transactionMock: vi.fn(),
  hashPasswordMock: vi.fn(),
  createSessionMock: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    invitationToken: { findUnique: invitationFindMock },
    user: { findUnique: userFindMock },
    keyValueSetting: { findUnique: settingMock },
    $transaction: transactionMock,
  },
}))
vi.mock('@/lib/server-auth', () => ({
  hashPassword: hashPasswordMock, createSession: createSessionMock, SESSION_COOKIE: 'eshop_session',
  mapDbToServerUser: (u: { id: string; email: string }) => ({ id: u.id, email: u.email }),
}))
const grantConsentMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/newsletter-store', () => ({ grantMarketingConsent: grantConsentMock }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: rateLimitMock }))

import { GET, POST } from './route'
import { resetRevokedCardPolicyCache } from '@/lib/revoked-card-policy'
import { buildAdminRevocationValue, buildRevokedCardValue, revokedCardRow, revokedCardRows } from '@/lib/revoked-card-policy-fixture'

const future = new Date(Date.now() + 60_000)
const post = (body: Record<string, unknown>) => POST(new NextRequest('https://shop.test/api/auth/invite', {
  method: 'POST', body: JSON.stringify({ privacyAcknowledged: true, ...body }), headers: { 'cf-connecting-ip': '203.0.113.1' },
}))

describe('/api/auth/invite validation and abuse protection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rateLimitMock.mockResolvedValue({ limited: false, remaining: 9, resetAt: Date.now() + 60_000 })
    hashPasswordMock.mockResolvedValue('new-hash')
    createSessionMock.mockResolvedValue('session-token')
    settingMock.mockResolvedValue(null)
    resetRevokedCardPolicyCache()
  })

  it('refuses to show or accept an invitation for a revoked card', async () => {
    settingMock.mockResolvedValue(revokedCardRow(buildRevokedCardValue({ '1234': 'u1' })))
    invitationFindMock.mockResolvedValue({ status: 'sent', expiresAt: future, userId: 'u1', email: 'buyer@test.com', cardNumber: '1234' })
    userFindMock.mockResolvedValue({ id: 'u1', email: 'buyer@test.com', name: 'Buyer', companyId: null })

    const shown = await GET(new NextRequest('https://shop.test/api/auth/invite?token=token'))
    const accepted = await post({ token: 'token', password: 'valid-password' })

    expect(shown.status).toBe(409)
    expect(await shown.json()).toEqual({ ok: false, error: 'card_revoked' })
    expect(accepted.status).toBe(409)
    expect(transactionMock).not.toHaveBeenCalled()
    expect(createSessionMock).not.toHaveBeenCalled()
  })

  it('refuses an invitation carrying a number revoked from the admin panel', async () => {
    settingMock.mockImplementation(revokedCardRows(null, { value: buildAdminRevocationValue({ '1234': 'u-former' }) }))
    invitationFindMock.mockResolvedValue({ status: 'sent', expiresAt: future, userId: 'u1', email: 'buyer@test.com', cardNumber: '1234' })
    userFindMock.mockResolvedValue({ id: 'u1', email: 'buyer@test.com', name: 'Buyer', companyId: null })

    const shown = await GET(new NextRequest('https://shop.test/api/auth/invite?token=token'))
    const accepted = await post({ token: 'token', password: 'valid-password' })

    expect(shown.status).toBe(409)
    expect(await shown.json()).toEqual({ ok: false, error: 'card_revoked' })
    expect(accepted.status).toBe(409)
    expect(transactionMock).not.toHaveBeenCalled()
    expect(createSessionMock).not.toHaveBeenCalled()
  })

  it('rejects a missing token without querying storage', async () => {
    const response = await GET(new NextRequest('https://shop.test/api/auth/invite'))
    expect(response.status).toBe(400)
    expect(invitationFindMock).not.toHaveBeenCalled()
  })

  it('does not reveal details for an invalid token', async () => {
    invitationFindMock.mockResolvedValue(null)
    const response = await GET(new NextRequest('https://shop.test/api/auth/invite?token=bad'))
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ ok: false, error: 'invalid_token' })
  })

  it('rate-limits before validating password or invitation state', async () => {
    rateLimitMock.mockResolvedValueOnce({ limited: true, remaining: 0, resetAt: Date.now() + 60_000 })
      .mockResolvedValueOnce({ limited: false, remaining: 9, resetAt: Date.now() + 60_000 })
    const response = await post({ token: 'token', password: 'valid-password' })
    expect(response.status).toBe(429)
    expect(invitationFindMock).not.toHaveBeenCalled()
  })

  it('rejects an already consumed invitation', async () => {
    invitationFindMock.mockResolvedValue({ status: 'accepted', expiresAt: future })
    const response = await post({ token: 'token', password: 'valid-password' })
    expect(response.status).toBe(409)
    expect(userFindMock).not.toHaveBeenCalled()
  })

  it('atomically consumes an invitation and establishes a new session', async () => {
    const invitation = { status: 'sent', expiresAt: future, userId: 'u1', email: 'buyer@test.com', cardNumber: '1234567890' }
    invitationFindMock.mockResolvedValue(invitation)
    userFindMock.mockResolvedValue({ id: 'u1', email: 'buyer@test.com', name: 'Buyer', companyId: 'company-a' })
    const tx = {
      invitationToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      user: { update: vi.fn().mockResolvedValue({ bonusPoints: 500 }) }, session: { deleteMany: vi.fn() },
      bonusTransaction: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
      keyValueSetting: { findUnique: vi.fn().mockResolvedValue(null) },
    }
    transactionMock.mockImplementation(async (fn) => fn(tx))
    const response = await post({ token: 'token', password: 'valid-password' })
    expect(response.status).toBe(200)
    expect(tx.invitationToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: 'sent' }) }))
    expect(tx.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      passwordHash: 'new-hash',
      mustChangePassword: false,
      privacyNoticeVersion: '2026-07-03',
      privacyAcknowledgedAt: expect.any(Date),
    }) }))
    expect(response.cookies.get('eshop_session')?.value).toBe('session-token')
  })

  it('requires the privacy notice acknowledgement before touching the invitation', async () => {
    const response = await post({ token: 'token', password: 'valid-password', privacyAcknowledged: undefined })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ ok: false, error: 'privacy_acknowledgement_required' })
    expect(invitationFindMock).not.toHaveBeenCalled()
    expect(transactionMock).not.toHaveBeenCalled()
  })

  it.each([
    ['an expired', { status: 'sent', expiresAt: new Date(Date.now() - 1000) }, 410, 'token_expired'],
    ['an undelivered (error)', { status: 'error', expiresAt: future }, 404, 'invalid_token'],
  ])('refuses %s invitation without creating a session', async (_label, invitation, status, error) => {
    invitationFindMock.mockResolvedValue({ userId: 'u1', email: 'buyer@test.com', cardNumber: '1234', ...invitation })
    const response = await post({ token: 'token', password: 'valid-password' })
    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ ok: false, error })
    expect(transactionMock).not.toHaveBeenCalled()
    expect(createSessionMock).not.toHaveBeenCalled()
  })

  it('voids a link mailed to an address the account no longer has (e.g. admin-corrected typo)', async () => {
    invitationFindMock.mockResolvedValue({ status: 'sent', expiresAt: future, userId: 'u1', email: 'buyer@gamil.com', cardNumber: '111' })
    userFindMock.mockResolvedValue({ id: 'u1', email: 'buyer@gmail.com', name: 'Buyer', companyId: null })

    const preview = await GET(new NextRequest('https://shop.test/api/auth/invite?token=token'))
    expect(preview.status).toBe(404)
    expect(await preview.json()).toEqual({ ok: false, error: 'invalid_token' })

    const response = await post({ token: 'token', password: 'valid-password' })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ ok: false, error: 'invalid_token' })
    expect(hashPasswordMock).not.toHaveBeenCalled()
    expect(transactionMock).not.toHaveBeenCalled()
    expect(createSessionMock).not.toHaveBeenCalled()
  })

  it('matches the invitation address case-insensitively', async () => {
    invitationFindMock.mockResolvedValue({ status: 'sent', expiresAt: future, userId: 'u1', email: 'buyer@test.com', cardNumber: '111' })
    userFindMock.mockResolvedValue({ id: 'u1', email: 'Buyer@Test.com', name: 'Buyer', companyId: null })
    const response = await GET(new NextRequest('https://shop.test/api/auth/invite?token=token'))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, name: 'Buyer', cardNumber: '111' })
  })

  it('grants the one-time welcome bonus on invitation acceptance', async () => {
    const invitation = { status: 'sent', expiresAt: future, userId: 'u1', email: 'buyer@test.com', cardNumber: '1234567890' }
    invitationFindMock.mockResolvedValue(invitation)
    userFindMock.mockResolvedValue({ id: 'u1', email: 'buyer@test.com', name: 'Buyer', companyId: 'company-a' })
    const tx = {
      invitationToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      user: { update: vi.fn().mockResolvedValue({ bonusPoints: 500 }) }, session: { deleteMany: vi.fn() },
      bonusTransaction: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
      keyValueSetting: { findUnique: vi.fn().mockResolvedValue(null) },
    }
    transactionMock.mockImplementation(async (fn) => fn(tx))

    const response = await post({ token: 'token', password: 'valid-password' })

    expect(response.status).toBe(200)
    expect(tx.bonusTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: 'u1', type: 'welcome', points: 500 }) })
    )
  })

  it('maps a concurrent consume loss to already_used and creates no session', async () => {
    invitationFindMock.mockResolvedValue({ status: 'sent', expiresAt: future, userId: 'u1', email: 'buyer@test.com', cardNumber: '1234567890' })
    userFindMock.mockResolvedValue({ id: 'u1', email: 'buyer@test.com', name: 'Buyer', companyId: 'company-a' })
    transactionMock.mockImplementation(async (fn) => fn({
      invitationToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      keyValueSetting: { findUnique: vi.fn().mockResolvedValue(null) },
    }))
    const response = await post({ token: 'token', password: 'valid-password' })
    expect(response.status).toBe(409)
    expect(createSessionMock).not.toHaveBeenCalled()
  })

  it.each([
    ['platform admin', { platformRole: 'admin', teamRole: null, superAdmin: false }],
    ['Super Admin', { platformRole: 'admin', teamRole: null, superAdmin: true }],
    ['staff manager', { platformRole: 'customer', teamRole: 'manager', superAdmin: false }],
  ])('refuses to activate an invitation on a %s account: token, password, role and sessions untouched', async (_label, roles) => {
    invitationFindMock.mockResolvedValue({ status: 'sent', expiresAt: future, userId: 's1', email: 'staff@test.com', cardNumber: '1234' })
    userFindMock.mockResolvedValue({ id: 's1', email: 'staff@test.com', name: 'Staff', companyId: null, mfaEnabled: true, ...roles })
    const response = await post({ token: 'token', password: 'valid-password' })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ ok: false, error: 'staff_account' })
    expect(hashPasswordMock).not.toHaveBeenCalled()
    expect(transactionMock).not.toHaveBeenCalled()
    expect(createSessionMock).not.toHaveBeenCalled()
    expect(response.headers.get('set-cookie')).toBeNull()
  })
})

describe('/api/auth/invite optional marketing consent at activation', () => {
  const invitation = { status: 'sent', expiresAt: future, userId: 'u1', email: 'buyer@test.com', cardNumber: '1234567890' }
  const activationTx = () => ({
    invitationToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    user: { update: vi.fn().mockResolvedValue({ bonusPoints: 500 }) }, session: { deleteMany: vi.fn() },
    bonusTransaction: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
    keyValueSetting: { findUnique: vi.fn().mockResolvedValue(null) },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    rateLimitMock.mockResolvedValue({ limited: false, remaining: 9, resetAt: Date.now() + 60_000 })
    hashPasswordMock.mockResolvedValue('new-hash')
    createSessionMock.mockResolvedValue('session-token')
    settingMock.mockResolvedValue(null)
    resetRevokedCardPolicyCache()
    invitationFindMock.mockResolvedValue(invitation)
    userFindMock.mockResolvedValue({ id: 'u1', email: 'buyer@test.com', name: 'Buyer', companyId: 'company-a', marketingConsent: false })
  })

  it('shows whether consent was already given at registration', async () => {
    userFindMock.mockResolvedValue({ id: 'u1', email: 'buyer@test.com', name: 'Buyer', companyId: null, marketingConsent: true })
    expect(await (await GET(new NextRequest('https://shop.test/api/auth/invite?token=token'))).json()).toMatchObject({ ok: true, marketingConsent: true })
  })

  it('records consent after the activation commits when the box is ticked', async () => {
    const tx = activationTx()
    transactionMock.mockImplementation(async (fn) => fn(tx))
    const response = await post({ token: 'token', password: 'valid-password', marketingConsent: true })
    expect(response.status).toBe(200)
    expect(grantConsentMock).toHaveBeenCalledWith(expect.anything(), { id: 'u1', email: 'buyer@test.com' }, expect.objectContaining({ source: 'activation' }))
    // The activation itself never writes consent.
    expect(tx.user.update.mock.calls[0]?.[0]?.data).not.toHaveProperty('marketingConsent')
  })

  it.each([undefined, false, 'true'])('records nothing when the box is not ticked (%s)', async (value) => {
    transactionMock.mockImplementation(async (fn) => fn(activationTx()))
    const response = await post({ token: 'token', password: 'valid-password', ...(value === undefined ? {} : { marketingConsent: value }) })
    expect(response.status).toBe(200)
    expect(grantConsentMock).not.toHaveBeenCalled()
  })

  it('a failure to record consent never blocks the activation', async () => {
    let call = 0
    transactionMock.mockImplementation(async (fn) => {
      call += 1
      if (call === 2) throw new Error('consent write failed')
      return fn(activationTx())
    })
    const response = await post({ token: 'token', password: 'valid-password', marketingConsent: true })
    expect(response.status).toBe(200)
    expect(response.cookies.get('eshop_session')?.value).toBe('session-token')
  })
})
