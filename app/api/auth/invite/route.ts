import { NextRequest, NextResponse } from 'next/server'
import { lockAccountOwner } from '@/lib/account-owner-lock'
import { logApiError } from '@/lib/observability'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { hashPassword, createSession, mapDbToServerUser, SESSION_COOKIE } from '@/lib/server-auth'
import { grantMarketingConsent } from '@/lib/newsletter-store'
import { hashInviteToken } from '@/lib/invitations'
import { grantWelcomeBonus } from '@/lib/bonus-ledger'
import { checkRateLimit } from '@/lib/rate-limit'
import { getClientIp } from '@/lib/request-ip'
import { isProtectedStaffAccount } from '@/lib/admin-permissions'
import { assertCardAssignable, isCardRevoked, isRevokedCardPolicyError } from '@/lib/revoked-card-policy'

export const runtime = 'nodejs'
const INVITE_ATTEMPT_LIMIT = { windowMs: 60 * 60 * 1000, maxAttempts: 10 }
const MAX_PASSWORD_LENGTH = 128
const PRIVACY_NOTICE_VERSION = '2026-07-03'

class InviteConsumedError extends Error {}

async function findValid(token: string | null) {
  if (!token) {
    return { ok: false as const, res: NextResponse.json({ ok: false, error: 'missing_token' }, { status: 400 }) }
  }
  const invitation = await prisma.invitationToken.findUnique({
    where: { tokenHash: hashInviteToken(token) },
  })
  if (!invitation || invitation.status === 'error') {
    return { ok: false as const, res: NextResponse.json({ ok: false, error: 'invalid_token' }, { status: 404 }) }
  }
  if (invitation.status === 'accepted') {
    return { ok: false as const, res: NextResponse.json({ ok: false, error: 'already_used' }, { status: 409 }) }
  }
  if (invitation.expiresAt < new Date()) {
    return { ok: false as const, res: NextResponse.json({ ok: false, error: 'token_expired' }, { status: 410 }) }
  }
  // The link is bound to the address it was mailed to: once the account email changes (e.g. an admin
  // corrects a typo), a link already sent to the old — possibly someone else's — mailbox is void.
  const user = await prisma.user.findUnique({ where: { id: invitation.userId } })
  if (!user || user.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase()) {
    return { ok: false as const, res: NextResponse.json({ ok: false, error: 'invalid_token' }, { status: 404 }) }
  }
  if (await isCardRevoked(invitation.cardNumber)) {
    return { ok: false as const, res: NextResponse.json({ ok: false, error: 'card_revoked' }, { status: 409 }) }
  }
  return { ok: true as const, invitation, user }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const found = await findValid(req.nextUrl.searchParams.get('token'))
    if (!found.ok) return found.res
    const inv = found.invitation
    return NextResponse.json({ ok: true, email: inv.email, name: found.user.name ?? '', cardNumber: inv.cardNumber, marketingConsent: found.user.marketingConsent === true })
  } catch (error) {
    if (isRevokedCardPolicyError(error)) {
      return NextResponse.json({ ok: false, error: 'temporarily_unavailable' }, { status: 503 })
    }
    logApiError("[auth/invite GET]", error)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const body = (await req.json()) as { token?: string; password?: string; privacyAcknowledged?: unknown; marketingConsent?: unknown }
    const tokenHash = hashInviteToken(body.token ?? '')
    const limits = await Promise.all([
      checkRateLimit(`invite:ip:${getClientIp(req)}`, INVITE_ATTEMPT_LIMIT),
      checkRateLimit(`invite:token:${tokenHash}`, INVITE_ATTEMPT_LIMIT),
    ])
    const limited = limits.find((item) => item.limited)
    if (limited) {
      return NextResponse.json({ ok: false, error: 'too_many_attempts' }, { status: 429 })
    }
    if (!body.password || body.password.length < 8) {
      return NextResponse.json({ ok: false, error: 'password_too_short' }, { status: 400 })
    }
    if (body.password.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ ok: false, error: 'password_too_long' }, { status: 400 })
    }
    // Activation is the cardholder's first use of the account: the privacy notice is acknowledged here.
    if (body.privacyAcknowledged !== true) {
      return NextResponse.json({ ok: false, error: 'privacy_acknowledgement_required' }, { status: 400 })
    }

    const found = await findValid(body.token ?? null)
    if (!found.ok) return found.res
    const { invitation: inv, user } = found
    // Card activation rewrites password, card and teamRole — never on a staff account.
    if (isProtectedStaffAccount(user)) {
      return NextResponse.json({ ok: false, error: 'staff_account' }, { status: 409 })
    }

    const passwordHash = await hashPassword(body.password)
    const companyId = user.companyId ?? `company_master_${randomUUID()}`
    const companyName = user.name || inv.email

    try {
      await prisma.$transaction(async (tx) => {
        await assertCardAssignable(inv.cardNumber, tx)
        // The conditional update is the single atomic consume operation. Concurrent
        // activation attempts cannot both move the same row out of `sent`.
        const consumed = await tx.invitationToken.updateMany({
          where: {
            tokenHash: hashInviteToken(body.token!),
            status: 'sent',
            acceptedAt: null,
            expiresAt: { gt: new Date() },
          },
          data: { status: 'accepted', acceptedAt: new Date() },
        })
        if (consumed.count !== 1) throw new InviteConsumedError()

        if (!user.companyId) {
          const cardTaken = await tx.company.findUnique({ where: { cardNumber: inv.cardNumber }, select: { id: true } })
          await tx.company.create({ data: { id: companyId, companyName, cardNumber: cardTaken ? null : inv.cardNumber } })
          // CompanyMember.userId has no foreign key (see lib/account-owner-lock).
          await lockAccountOwner(tx, user.id)
          await tx.companyMember.create({
            data: {
              id: randomUUID(), companyId, userId: user.id, email: inv.email,
              name: user.name ?? inv.email, role: 'admin', addedBy: 'invitation',
            },
          })
        }
        await tx.user.update({
          where: { id: user.id },
          data: {
            passwordHash, mustChangePassword: false, cardNumber: inv.cardNumber,
            companyId, companyName, teamRole: 'admin',
            privacyNoticeVersion: PRIVACY_NOTICE_VERSION, privacyAcknowledgedAt: new Date(),
          },
        })
        await grantWelcomeBonus(tx, user.id)
        await tx.session.deleteMany({ where: { userId: user.id } })
      }, { isolationLevel: 'Serializable' })
    } catch (error) {
      if (error instanceof InviteConsumedError || (error as { code?: string })?.code === 'P2034') {
        return NextResponse.json({ ok: false, error: 'already_used' }, { status: 409 })
      }
      throw error
    }

    // Optional marketing consent (unticked by default). Recorded after the activation commits,
    // outside its serializable transaction: a failure here never blocks the activation and
    // leaves the client without consent (no marketing email), which is the safe direction.
    if (body.marketingConsent === true) {
      try {
        await prisma.$transaction((tx) => grantMarketingConsent(tx, { id: user.id, email: user.email }, {
          request: req, actor: mapDbToServerUser(user), source: 'activation',
        }))
      } catch (error) {
        logApiError('[auth/invite POST] marketing consent', error)
      }
    }

    const sessionToken = await createSession(user.id)
    const res = NextResponse.json({ ok: true, email: inv.email })
    res.cookies.set(SESSION_COOKIE, sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    })
    return res
  } catch (error) {
    if (isRevokedCardPolicyError(error, 'card_revoked')) {
      return NextResponse.json({ ok: false, error: 'card_revoked' }, { status: 409 })
    }
    if (isRevokedCardPolicyError(error)) {
      return NextResponse.json({ ok: false, error: 'temporarily_unavailable' }, { status: 503 })
    }
    logApiError("[auth/invite POST]", error)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

