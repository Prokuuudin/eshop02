import 'server-only'

import { randomUUID } from 'node:crypto'
import type { MailDeliveryChannel, MailSend, MailSendAssetPurpose, MailSendKind, Prisma } from '@/generated/prisma/client'
import { AccountOwnerMissingError } from '@/lib/account-owner-lock'
import { lockMediaAssets } from '@/lib/media-asset-store'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { documentImageAssets } from './document'
import { parseMailTemplateContent, type MailDraftAccess, type MailScenario, type MailTemplateContent } from './saved-mail'

type SendAsset = { name: string; purpose: MailSendAssetPurpose; fileName: string }
export class MailSendAssetError extends Error {
  constructor(readonly code: 'asset_not_found' | 'attachments_too_large') {
    super(code === 'asset_not_found' ? 'Mail send asset missing' : 'Mail send attachments too large')
  }
}
type AudienceSummary =
  | { kind: 'manual' | 'accounts' }
  | { kind: 'segment' | 'list'; key: string }
  /** Stage 5c: one allowlisted test address, by its id (never the address itself). */
  | { kind: 'test'; key: string }

export type PlannedDelivery = {
  targetKey?: string
  channel: MailDeliveryChannel
  accountId?: string
  subscriberId?: string
  email?: string
  excludedReason?: string
}

export type MailSendPlan = {
  id?: string
  kind: MailSendKind
  actorId: string
  actorName: string
  name: string
  scenario: MailScenario
  access: MailDraftAccess
  channels: MailDeliveryChannel[]
  idempotencyKey: string
  requestHash: string
  draft?: { id: string; revision: number }
  sourceTemplateId?: string
  ownerToken: string
  audience: AudienceSummary | null
  content: MailTemplateContent
  preview: { html: string; text: string }
  totals?: Prisma.InputJsonObject
  attachments: { name: string; fileName: string }[]
  deliveries: PlannedDelivery[]
}

export function maskRecipient(email: string | undefined): string | null {
  const domain = email?.trim().toLowerCase().split('@')[1]
  return domain && /^[a-z0-9][a-z0-9.-]{0,252}$/u.test(domain) ? `***@${domain}` : null
}

/** Before any legacy delivery, refuse to bypass a journal left by a newer release. */
export async function legacyCampaignSendingBlocked(): Promise<boolean> {
  return (await prisma.mailSend.findFirst({ where: { kind: 'campaign' }, select: { id: true } })) !== null
}

export async function findMailSendByKey(
  tx: ExtendedTransactionClient,
  actorId: string,
  kind: MailSendKind,
  idempotencyKey: string,
): Promise<Pick<MailSend, 'id' | 'requestHash' | 'status' | 'totals'> | null> {
  return tx.mailSend.findUnique({
    where: { actorId_kind_idempotencyKey: { actorId, kind, idempotencyKey } },
    select: { id: true, requestHash: true, status: true, totals: true },
  })
}

/**
 * Persist a deduplicated plan and synthetic preview in the caller's claim transaction.
 * The caller resolves the actor, audience and permissions and guards the draft revision.
 * No recipient address or personalised preview belongs in this snapshot.
 */
export async function createMailSend(tx: ExtendedTransactionClient, plan: MailSendPlan): Promise<string> {
  const parsed = parseMailTemplateContent(plan.scenario === 'marketing' ? 'marketing' : 'service', plan.content)
  if (!parsed.ok) throw new Error('Invalid mail send content')
  const content = parsed.content
  const accountIds = new Set([plan.actorId])
  for (const delivery of plan.deliveries) {
    if (delivery.accountId) accountIds.add(delivery.accountId)
  }
  // Match account-owner-lock.ts in one round trip. A merge must see the historical
  // link or finish before we read the owner. Acquire user locks before asset locks.
  const foundAccounts = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User" WHERE id = ANY(${[...accountIds]}) ORDER BY id FOR KEY SHARE`
  if (foundAccounts.length !== accountIds.size) {
    for (const { id } of foundAccounts) accountIds.delete(id)
    throw new AccountOwnerMissingError([...accountIds][0])
  }
  const assetRefs: SendAsset[] = [...new Set(documentImageAssets(content.document))]
    .map(name => ({ name, purpose: 'letter_image', fileName: name }))
  if (content.card.image) {
    assetRefs.push({ name: content.card.image, purpose: 'card_image', fileName: content.card.image })
  }
  const attachments = plan.attachments.map(({ name, fileName }) => ({ name, fileName }))
  const uniqueAttachments = new Map(attachments.map(attachment => [attachment.name, attachment]))
  for (const attachment of uniqueAttachments.values()) {
    assetRefs.push({ name: attachment.name, purpose: 'attachment', fileName: attachment.fileName })
  }
  const assetNames = [...new Set(assetRefs.map(ref => ref.name))]
  const locked = new Map((await lockMediaAssets(tx, assetNames)).map(asset => [asset.name, asset]))
  const assets = assetRefs.map(ref => {
    const asset = locked.get(ref.name)
    if (!asset) throw new MailSendAssetError('asset_not_found')
    return {
      assetName: asset.name, purpose: ref.purpose, fileName: ref.fileName,
      mimeType: asset.mimeType, size: asset.size, sha256: asset.sha256,
    }
  })
  if (attachments.reduce((total, attachment) => total + (locked.get(attachment.name)?.size ?? 0), 0) > 20 * 1024 * 1024) {
    throw new MailSendAssetError('attachments_too_large')
  }

  const audience = plan.audience && ('key' in plan.audience
    ? { kind: plan.audience.kind, key: plan.audience.key }
    : { kind: plan.audience.kind })
  const snapshot = {
    content,
    audience,
    attachments,
    preview: { html: plan.preview.html, text: plan.preview.text },
  } satisfies Prisma.InputJsonObject
  const now = new Date()

  const { id } = await tx.mailSend.create({
    data: {
      id: plan.id,
      kind: plan.kind,
      actorId: plan.actorId,
      actorName: plan.actorName,
      name: plan.name,
      subject: content.subject,
      scenario: plan.scenario,
      access: plan.access,
      channels: plan.channels,
      idempotencyKey: plan.idempotencyKey,
      requestHash: plan.requestHash,
      draftId: plan.draft?.id,
      draftRevision: plan.draft?.revision,
      sourceTemplateId: plan.sourceTemplateId,
      ownerToken: plan.ownerToken,
      heartbeatAt: now,
      snapshotVersion: 1,
      snapshot,
      totals: plan.totals,
      deliveries: { createMany: { data: plan.deliveries.map(delivery => ({
        channel: delivery.channel,
        targetKey: delivery.targetKey ?? randomUUID(),
        accountId: delivery.accountId,
        subscriberId: delivery.subscriberId,
        emailMask: maskRecipient(delivery.email),
        status: delivery.excludedReason ? 'skipped' : 'pending',
        reason: delivery.excludedReason,
        finishedAt: delivery.excludedReason ? now : undefined,
      })) } },
      assets: { createMany: { data: assets } },
    },
    select: { id: true },
  })
  return id
}
