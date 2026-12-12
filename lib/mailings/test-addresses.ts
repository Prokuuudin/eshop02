import 'server-only'

import type { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { appendServerAudit } from '@/lib/server-audit'
import type { ServerUser } from '@/lib/server-auth'
import { hasAdminPermission } from '@/lib/admin-permissions'
import { SAVED_MAIL_TRANSACTION } from './draft-store'

/**
 * Stage 5c allowlist: exact addresses a platform admin approved for one operator's test letters.
 * No wildcard, no free input at send time. An entry is disabled, never deleted, so the journal of
 * past tests keeps its meaning. The audit stores the operator, a mask and the label, not the address.
 */

export const TEST_ADDRESS_LIMITS = { address: 254, label: 60, perOperator: 10 } as const
// Exact addresses only: no wildcard-looking characters (* ?) and a single recipient.
const EMAIL = /^[a-z0-9._%+'-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u
const LABEL = /^[^\u0000-\u001f\u007f<>]*$/u

type Actor = { request: NextRequest; user: ServerUser }
export type TestAddressRow = {
  id: string; operatorId: string; operatorName: string; address: string; label: string
  createdAt: Date; disabledAt: Date | null
}
export type TestAddressFailure = { ok: false; error: 'invalid_address' | 'invalid_label' | 'invalid_operator' | 'too_many' | 'already_allowed' | 'not_found' }

/** Allowlist management: platform admin with marketing.manage and users.manage (stage 5 plan). */
export function canManageTestAddresses(user: Parameters<typeof hasAdminPermission>[0]): boolean {
  return user?.platformRole === 'admin' && hasAdminPermission(user, 'marketing.manage') && hasAdminPermission(user, 'users.manage')
}

export function normalizeTestAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const address = value.trim().toLowerCase()
  return address.length <= TEST_ADDRESS_LIMITS.address && EMAIL.test(address) ? address : null
}

export function maskTestAddress(address: string): string {
  const [local, domain] = address.split('@')
  return `${local.slice(0, 1)}***@${domain}`
}

function parseLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const label = value.trim().replace(/\s+/gu, ' ')
  return label.length >= 1 && label.length <= TEST_ADDRESS_LIMITS.label && LABEL.test(label) ? label : null
}

/** Platform admins who may send test letters: the only possible operators of an address. */
export async function listTestOperators(): Promise<{ id: string; name: string }[]> {
  const rows = await prisma.user.findMany({
    where: { platformRole: 'admin', mustChangePassword: false },
    select: { id: true, name: true, email: true },
    orderBy: { name: 'asc' },
    take: 200,
  })
  return rows.map(row => ({ id: row.id, name: row.name?.trim() || maskTestAddress(row.email.toLowerCase()) }))
}

type StoredRow = { id: string; operatorId: string; normalizedAddress: string; label: string; createdAt: Date; disabledAt: Date | null }

async function withNames(rows: StoredRow[]): Promise<TestAddressRow[]> {
  const operators = new Map((await listTestOperators()).map(op => [op.id, op.name]))
  return rows.map(({ normalizedAddress, ...row }) => ({ ...row, address: normalizedAddress, operatorName: operators.get(row.operatorId) ?? '—' }))
}

const rowSelect = { id: true, operatorId: true, normalizedAddress: true, label: true, createdAt: true, disabledAt: true } as const

/** Active addresses of one operator, for the send dialog. */
export async function listOwnTestAddresses(operatorId: string): Promise<{ id: string; address: string; label: string }[]> {
  const rows = await prisma.mailTestAddress.findMany({
    where: { operatorId, disabledAt: null }, select: { id: true, normalizedAddress: true, label: true }, orderBy: { createdAt: 'asc' },
  })
  return rows.map(row => ({ id: row.id, address: row.normalizedAddress, label: row.label }))
}

/** The whole allowlist, for its managers only. */
export async function listAllTestAddresses(): Promise<TestAddressRow[]> {
  const rows = await prisma.mailTestAddress.findMany({ select: rowSelect, orderBy: [{ disabledAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }], take: 500 })
  return withNames(rows)
}

/** The active entry the operator may send to right now, or null. Checked at request and before SMTP. */
export async function activeTestAddress(id: string, operatorId: string): Promise<{ id: string; address: string } | null> {
  const row = await prisma.mailTestAddress.findFirst({ where: { id, operatorId, disabledAt: null }, select: { id: true, normalizedAddress: true } })
  return row ? { id: row.id, address: row.normalizedAddress } : null
}

export async function addTestAddress(
  input: { operatorId: unknown; address: unknown; label: unknown }, actor: Actor,
): Promise<{ ok: true; id: string } | TestAddressFailure> {
  const address = normalizeTestAddress(input.address)
  if (!address) return { ok: false, error: 'invalid_address' }
  const label = parseLabel(input.label)
  if (!label) return { ok: false, error: 'invalid_label' }
  if (typeof input.operatorId !== 'string') return { ok: false, error: 'invalid_operator' }
  const operatorId = input.operatorId
  return prisma.$transaction(async tx => {
    const operator = await tx.user.findFirst({ where: { id: operatorId, platformRole: 'admin', mustChangePassword: false }, select: { id: true } })
    if (!operator) return { ok: false, error: 'invalid_operator' } as const
    // One writer per operator: the limit and the unique pair are checked together.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(602521, hashtext(${operatorId}))`
    const existing = await tx.mailTestAddress.findUnique({
      where: { operatorId_normalizedAddress: { operatorId, normalizedAddress: address } }, select: { id: true, disabledAt: true },
    })
    if (existing && !existing.disabledAt) return { ok: false, error: 'already_allowed' } as const
    const active = await tx.mailTestAddress.count({ where: { operatorId, disabledAt: null } })
    if (active >= TEST_ADDRESS_LIMITS.perOperator) return { ok: false, error: 'too_many' } as const
    const { id } = existing
      ? await tx.mailTestAddress.update({
        where: { id: existing.id },
        data: { label, disabledAt: null, disabledById: null, createdAt: new Date(), createdById: actor.user.id },
        select: { id: true },
      })
      : await tx.mailTestAddress.create({ data: { operatorId, normalizedAddress: address, label, createdById: actor.user.id }, select: { id: true } })
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_test_address.allowed', entityType: 'mail_test_address', entityId: id,
      after: { operatorId, address: maskTestAddress(address), label },
    })
    return { ok: true, id } as const
  }, SAVED_MAIL_TRANSACTION)
}

export async function disableTestAddress(id: string, actor: Actor): Promise<{ ok: true } | TestAddressFailure> {
  return prisma.$transaction(async tx => {
    const row = await tx.mailTestAddress.findUnique({ where: { id }, select: { operatorId: true, normalizedAddress: true, label: true, disabledAt: true } })
    if (!row || row.disabledAt) return { ok: false, error: 'not_found' } as const
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(602521, hashtext(${row.operatorId}))`
    const changed = await tx.mailTestAddress.updateMany({ where: { id, disabledAt: null }, data: { disabledAt: new Date(), disabledById: actor.user.id } })
    if (!changed.count) return { ok: false, error: 'not_found' } as const
    await appendServerAudit(tx, actor.request, actor.user, {
      action: 'mail_test_address.disabled', entityType: 'mail_test_address', entityId: id,
      after: { operatorId: row.operatorId, address: maskTestAddress(row.normalizedAddress), label: row.label },
    })
    return { ok: true } as const
  }, SAVED_MAIL_TRANSACTION)
}
