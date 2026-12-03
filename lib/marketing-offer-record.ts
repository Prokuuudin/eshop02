import { Prisma } from '@/generated/prisma/client'
import type { ExtendedTransactionClient } from '@/lib/prisma'

/**
 * Per-account state of the "subscribe to offers" prompt (modal, then banner): one
 * KeyValueSetting row `marketing:offer:<userId>`, so it is the same on every device and
 * browser. It only records when the prompt was shown and whether the client declined
 * further prompts. It is never consent and never an opt-out: consent lives on the account
 * (User.marketingConsent), opt-outs on the suppression list (lib/marketing-suppression.ts).
 */
export const MARKETING_OFFER_PREFIX = 'marketing:offer:'

export type MarketingOfferDeclineVia = 'modal' | 'banner' | 'account'

export type MarketingOfferRecord = {
  modalShownAt?: string
  bannerShownAt?: string
  /** No more prompts: "No, thanks", "Don't offer again", or consent withdrawn in the account. */
  declinedAt?: string
  declinedVia?: MarketingOfferDeclineVia
}

export function marketingOfferKey(userId: string): string {
  return `${MARKETING_OFFER_PREFIX}${userId}`
}

const DECLINE_VIA: readonly MarketingOfferDeclineVia[] = ['modal', 'banner', 'account']

export function parseMarketingOfferRecord(value: unknown): MarketingOfferRecord {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const iso = (x: unknown) => (typeof x === 'string' && Number.isFinite(Date.parse(x)) ? x : undefined)
  const record: MarketingOfferRecord = {}
  if (iso(v.modalShownAt)) record.modalShownAt = iso(v.modalShownAt)
  if (iso(v.bannerShownAt)) record.bannerShownAt = iso(v.bannerShownAt)
  if (iso(v.declinedAt)) {
    record.declinedAt = iso(v.declinedAt)
    record.declinedVia = DECLINE_VIA.includes(v.declinedVia as MarketingOfferDeclineVia) ? v.declinedVia as MarketingOfferDeclineVia : 'modal'
  }
  return record
}

/**
 * Stops further prompts for the account. Idempotent: the first decline is kept. Does not
 * touch consent or the suppression list.
 */
export async function declineMarketingOfferPrompts(
  db: Pick<ExtendedTransactionClient, 'keyValueSetting'>,
  userId: string,
  via: MarketingOfferDeclineVia,
  now: Date = new Date(),
): Promise<void> {
  const key = marketingOfferKey(userId)
  const row = await db.keyValueSetting.findUnique({ where: { key }, select: { value: true } })
  const current = parseMarketingOfferRecord(row?.value)
  if (current.declinedAt) return
  const value = { ...current, declinedAt: now.toISOString(), declinedVia: via } as unknown as Prisma.InputJsonValue
  await db.keyValueSetting.upsert({ where: { key }, create: { key, value }, update: { value } })
}
