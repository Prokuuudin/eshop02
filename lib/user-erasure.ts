import 'server-only'
import { randomBytes } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { hashPassword } from '@/lib/server-auth'
import { unsubscribeFromMarketing } from '@/lib/newsletter-store'
import { emailChangeKey } from '@/lib/email-change'
import { marketingOfferKey } from '@/lib/marketing-offer-record'

/**
 * GDPR erasure by anonymisation (Art. 17). Personal data cannot be hard-deleted
 * because orders/invoices must be retained for tax/accounting; instead every PII
 * field tied to the account is scrubbed or its record removed, and login is
 * permanently locked. Financial rows survive with their personal fields blanked.
 */

const anonEmail = (userId: string): string => `anon-${userId}@deleted.invalid`

export type UserExport = {
  exportedAt: string
  profile: Record<string, unknown>
  orders: unknown[]
  invoices: unknown[]
  reviews: unknown[]
  savedAddresses: unknown[]
  productNews: unknown[]
  returnRequests: unknown[]
  wishlist: unknown[]
  notifications: unknown[]
  accessRequests: unknown[]
  invitations: unknown[]
}

/**
 * Assembles everything the platform holds about a data subject (Art. 15/20).
 * With an account (`id`), everything is selected by owner: its orders, the invoices and returns
 * of those orders, and its saved addresses. The account e-mail is changeable, so it must never
 * pull in someone else's records. `id` is null only for a staff export of a guest who checked
 * out without an account (see admin/customers/export): orders, saved addresses, returns and
 * access requests are then keyed by that e-mail; the account-only tables come back empty.
 */
export async function exportUserData(params: {
  id: string | null
  email: string
}): Promise<UserExport> {
  const { id, email } = params
  const emailLower = email.toLowerCase()

  // Orders first — invoices are scoped through them so a company member's personal
  // export never dumps company-wide invoices (Invoice has no per-user key of its own).
  const orders = await prisma.order.findMany({
    where: id ? { userId: id } : { email: emailLower },
    orderBy: { createdAt: 'desc' },
  })
  const orderIds = orders.map((o) => o.id)

  const [profile, savedAddresses, productNews, returnRequests, invoices,
    wishlist, notifications, accessRequests, invitations] =
    await Promise.all([
      id
        ? prisma.user.findUnique({
            where: { id },
            select: {
              id: true, email: true, name: true, phone: true, cardNumber: true, avatarUrl: true,
              platformRole: true, companyId: true, companyName: true, teamRole: true,
              bonusPoints: true, createdAt: true, marketingConsent: true,
              marketingConsentAt: true, privacyNoticeVersion: true, privacyAcknowledgedAt: true,
            },
          })
        : Promise.resolve({ email: emailLower, note: 'Guest checkout - no registered account' }),
      prisma.savedAddress.findMany({ where: id ? { userId: id } : { email: emailLower } }),
      id ? prisma.productNewsSubscription.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' } }) : Promise.resolve([]),
      prisma.returnRequest.findMany({ where: id ? { orderId: { in: orderIds } } : { email: emailLower } }),
      orderIds.length ? prisma.invoice.findMany({ where: { orderId: { in: orderIds } } }) : Promise.resolve([]),
      id ? prisma.wishlistItem.findMany({ where: { userId: id }, orderBy: { addedAt: 'desc' } }) : Promise.resolve([]),
      id ? prisma.userNotification.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' } }) : Promise.resolve([]),
      // An access request has no owner key, only an unverified e-mail: staff export of a guest only.
      id ? Promise.resolve([]) : prisma.accessRequest.findMany({
        where: { email: emailLower },
        select: {
          id: true, email: true, name: true, phone: true, companyId: true, companyName: true,
          cardNumber: true, status: true, requestedAt: true, reviewedAt: true,
          approvedTeamRole: true, reviewNote: true, requestType: true, message: true, language: true,
          privacyNoticeVersion: true, privacyAcknowledgedAt: true,
          marketingConsent: true, marketingConsentAt: true,
        },
        orderBy: { requestedAt: 'desc' },
      }),
      id ? prisma.invitationToken.findMany({
        where: { userId: id },
        select: { id: true, email: true, cardNumber: true, language: true, status: true, expiresAt: true, acceptedAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }) : Promise.resolve([]),
    ])

  return {
    exportedAt: new Date().toISOString(),
    profile: (profile ?? {}) as Record<string, unknown>,
    orders,
    invoices,
    // Reviews are intentionally omitted: the schema has no userId FK on Review, and
    // matching by the mutable `author` display name would return third parties' reviews
    // (over-disclosure). Review erasure is handled manually until a userId FK is added.
    reviews: [],
    savedAddresses,
    productNews,
    returnRequests,
    wishlist,
    notifications,
    accessRequests,
    invitations,
  }
}

/** Irreversibly anonymises the account and everything linked to it. */
export async function anonymizeUser(params: {
  id: string
  email: string
}): Promise<void> {
  const { id, email } = params
  const emailLower = email.toLowerCase()
  const scrubbedEmail = anonEmail(id)
  // A valid bcrypt hash of a random secret nobody knows — login can never succeed again,
  // and password reset is impossible because the email is gone.
  const lockedHash = await hashPassword(randomBytes(24).toString('hex'))
  // Preserve only slow one-way proofs of the card contacts. The plaintext email
  // and phone are still erased, but the already-issued card remains reclaimable
  // by a person who can submit either original factor again.
  const sourceUser = await prisma.user.findUnique({ where: { id }, select: { phone: true, cardNumber: true } })
  const hasIssuedCard = Boolean(sourceUser?.cardNumber)
  const recoveryEmailHash = hasIssuedCard && emailLower && !emailLower.endsWith('@client.local')
    ? await hashPassword(`email:${emailLower}`)
    : null
  const phoneDigits = sourceUser?.phone?.replace(/\D/g, '') ?? ''
  const phoneLast4 = phoneDigits.length >= 4 ? phoneDigits.slice(-4) : ''
  const recoveryPhoneHash = phoneLast4 ? await hashPassword(`phone-last4:${phoneLast4}`) : null

  await prisma.$transaction(async (tx) => {
    // Only what this account owns. The account e-mail can be set to anyone's address, so a match
    // on it would let one customer erase another customer's orders, returns and requests.
    const ownedOrderIds = (await tx.order.findMany({ where: { userId: id }, select: { id: true } })).map((order) => order.id)

    // Financial records: keep the row, blank the personal fields.
    await tx.order.updateMany({
      where: { userId: id },
      data: {
        firstName: 'Deleted', lastName: 'User', email: scrubbedEmail,
        phone: '', address: '', city: '', postalCode: null,
      },
    })

    await tx.returnRequest.updateMany({
      where: { orderId: { in: ownedOrderIds } },
      data: { firstName: 'Deleted', lastName: 'User', email: scrubbedEmail, phone: '' },
    })

    // Reviews are deliberately NOT touched here: Review has no userId FK, and a sweep by
    // the mutable `author` display name would overwrite every same-named user's reviews
    // (cross-account data loss). Review erasure is handled manually until a FK exists.

    // Pure-PII / intent records: remove entirely.
    await tx.savedAddress.deleteMany({ where: { userId: id } })
    await tx.keyValueSetting.deleteMany({ where: { key: { in: [emailChangeKey(id), marketingOfferKey(id)] } } })
    await tx.wishlistItem.deleteMany({ where: { userId: id } })
    await tx.productNewsSubscription.deleteMany({ where: { userId: id } })
    await tx.companyMember.deleteMany({ where: { userId: id } })
    await tx.userNotification.deleteMany({ where: { userId: id } })
    // End every session (logs the account out everywhere).
    await tx.session.deleteMany({ where: { userId: id } })

    // Finally scrub the account itself and lock it.
    await tx.user.update({
      where: { id },
      data: {
        email: scrubbedEmail,
        name: null,
        phone: null,
        // The card is an issued entitlement, not account profile data. Keep its
        // association with this anonymised shell so self-registration can safely
        // reactivate it; all contact/profile data remains scrubbed.
        cardNumber: sourceUser?.cardNumber ?? null,
        cardRecoveryEmailHash: recoveryEmailHash,
        cardRecoveryPhoneHash: recoveryPhoneHash,
        avatarUrl: null,
        companyId: null,
        companyName: null,
        teamRole: null,
        bonusPoints: 0,
        passwordHash: lockedHash,
        mustChangePassword: hasIssuedCard,
        privacyNoticeVersion: null,
        privacyAcknowledgedAt: null,
        marketingConsent: false,
        marketingConsentAt: null,
      },
    })
  })

  // Marketing suppression lives in the KV store (outside the relational tx).
  await unsubscribeFromMarketing(emailLower, 'erasure')
}
