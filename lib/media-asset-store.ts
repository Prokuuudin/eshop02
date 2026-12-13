import 'server-only'

import { createHash, randomUUID } from 'node:crypto'
import type { NextRequest } from 'next/server'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { appendServerAudit } from '@/lib/server-audit'
import type { ServerUser } from '@/lib/server-auth'
import { isBroadcastBannerName } from '@/lib/broadcast-banner'

// Media bytes live only in the MediaAsset table; there is no filesystem or
// external storage copy, so every mutation and its audit row share one
// PostgreSQL transaction and roll back together.

export type MediaAuditContext = { actor: ServerUser; request: NextRequest }
type MediaFingerprint = { path: string; mimeType: string; size: number; sha256: string }
type LockedAsset = { name: string; mimeType: string; size: number; sha256: string }

// Uploads of up to 50 MB video travel inside the interactive transaction.
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 60_000 }

export const mediaPath = (name: string): string => `/api/media/${name}`

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function fingerprint(name: string, mimeType: string, size: number, sha256: string): MediaFingerprint {
  return { path: mediaPath(name), mimeType, size, sha256 }
}

/**
 * Row-locks the named assets (stable order, no deadlocks between batches) and
 * returns their metadata. The hash is computed by PostgreSQL so the bytes are
 * never loaded into the application just to be audited.
 */
export async function lockMediaAssets(tx: ExtendedTransactionClient, names: string[]): Promise<LockedAsset[]> {
  if (names.length === 0) return []
  const rows = await tx.$queryRaw<LockedAsset[]>`
    SELECT name, "mimeType", size, encode(sha256(data), 'hex') AS sha256
    FROM "MediaAsset"
    WHERE name = ANY(${names})
    ORDER BY name
    FOR UPDATE`
  return rows.map((row) => ({ ...row, size: Number(row.size) }))
}

/**
 * Names among `names` that a mailing still uses (stage 4, owner decision Ч2): an attachment of a
 * saved draft (`MailDraft.attachmentNames`) or of a card already delivered to client accounts
 * (`UserNotification.attachments`, whose `path` is `/api/media/<name>`, percent-encoded by the
 * upload route), or an asset linked to a send snapshot. Such files cannot be deleted or replaced:
 * either would change or break what was prepared or sent. Called after `lockMediaAssets`, so a draft saved at the same moment (it share-locks
 * the same rows, lib/mailings/draft-store.ts) is either seen here or fails to find the file.
 */
async function assetsInUse(tx: ExtendedTransactionClient, names: string[]): Promise<string[]> {
  if (names.length === 0) return []
  const encoded = names.map((name) => encodeURIComponent(name))
  const rows = await tx.$queryRaw<{ name: string }[]>`
    SELECT n.name
    FROM unnest(${names}::text[], ${encoded}::text[]) AS n(name, encoded)
    WHERE EXISTS (SELECT 1 FROM "MailDraft" d WHERE d."attachmentNames" @> ARRAY[n.name])
       OR EXISTS (SELECT 1 FROM "MailSendAsset" s WHERE s."assetName" = n.name)
       OR EXISTS (SELECT 1 FROM "ScheduledMailingAsset" s WHERE s."assetName" = n.name)
       OR EXISTS (
         SELECT 1 FROM "UserNotification" u
         WHERE u.attachments IS NOT NULL
           AND (u.attachments @> jsonb_build_array(jsonb_build_object('path', '/api/media/' || n.name))
             OR u.attachments @> jsonb_build_array(jsonb_build_object('path', '/api/media/' || n.encoded))))
    ORDER BY n.name`
  return rows.map((row) => row.name)
}

export async function createMediaAsset(
  input: { name: string; mimeType: string; size: number; bytes: Uint8Array<ArrayBuffer> },
  audit: MediaAuditContext,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.mediaAsset.create({
      data: { name: input.name, mimeType: input.mimeType, size: input.size, data: input.bytes },
    })
    await appendServerAudit(tx, audit.request, audit.actor, {
      action: 'media.uploaded', entityType: 'media_asset', entityId: input.name, entityTitle: input.name,
      before: null,
      after: fingerprint(input.name, input.mimeType, input.size, digest(input.bytes)),
    })
  }, TRANSACTION_OPTIONS)
}

export type ReplaceMediaResult = 'replaced' | 'unchanged' | 'not_found' | 'protected' | 'in_use'

/** Replaces bytes in place under the same name, so every existing link keeps working. */
export async function replaceMediaAsset(
  name: string,
  input: { mimeType: string; size: number; bytes: Uint8Array<ArrayBuffer> },
  audit: MediaAuditContext,
): Promise<ReplaceMediaResult> {
  if (isBroadcastBannerName(name)) return 'protected'
  return prisma.$transaction(async (tx) => {
    const [current] = await lockMediaAssets(tx, [name])
    if (!current) return 'not_found'
    if ((await assetsInUse(tx, [name])).length > 0) return 'in_use'
    const sha256 = digest(input.bytes)
    if (current.sha256 === sha256 && current.mimeType === input.mimeType && current.size === input.size) {
      return 'unchanged'
    }
    await tx.mediaAsset.update({
      where: { name },
      data: { data: input.bytes, mimeType: input.mimeType, size: input.size },
    })
    await appendServerAudit(tx, audit.request, audit.actor, {
      action: 'media.replaced', entityType: 'media_asset', entityId: name, entityTitle: name,
      before: fingerprint(name, current.mimeType, current.size, current.sha256),
      after: fingerprint(name, input.mimeType, input.size, sha256),
    })
    return 'replaced'
  }, TRANSACTION_OPTIONS)
}

/**
 * Deletes the existing assets among `names` that no mailing uses; resolves to the names actually
 * deleted and the existing ones kept because a mailing uses them.
 */
export async function deleteMediaAssets(names: string[], audit: MediaAuditContext): Promise<{ deleted: string[]; inUse: string[] }> {
  return prisma.$transaction(async (tx) => {
    const locked = await lockMediaAssets(tx, [...new Set(names)].filter((name) => !isBroadcastBannerName(name)))
    const inUse = await assetsInUse(tx, locked.map((row) => row.name))
    const rows = locked.filter((row) => !inUse.includes(row.name))
    if (rows.length === 0) return { deleted: [], inUse }
    const deleted = rows.map((row) => row.name)
    await tx.mediaAsset.deleteMany({ where: { name: { in: deleted } } })
    // One request id groups the per-file rows of a bulk delete.
    const requestId = randomUUID()
    for (const row of rows) {
      await appendServerAudit(tx, audit.request, audit.actor, {
        action: 'media.deleted', entityType: 'media_asset', entityId: row.name, entityTitle: row.name,
        requestId,
        before: fingerprint(row.name, row.mimeType, row.size, row.sha256),
        after: null,
      })
    }
    return { deleted, inUse }
  }, TRANSACTION_OPTIONS)
}
