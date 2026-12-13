/**
 * Server checks of the images a MailDocument references. Only immutable files produced by the
 * mailing image upload (`broadcast-banner-<uuid>.jpg|png`, JPEG/PNG ≤ 1 MB, protected from
 * deletion and replacement by lib/media-asset-store.ts) can be used, as for the PR #109 banner.
 */
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { BROADCAST_BANNER_MAX_BYTES, broadcastBannerMime, isBroadcastBannerName } from '@/lib/broadcast-banner'

/** True when every name is an existing, valid mailing image. */
export async function verifyMailImages(names: string[], db: Pick<ExtendedTransactionClient, 'mediaAsset'> = prisma): Promise<boolean> {
  const unique = [...new Set(names)]
  if (!unique.length) return true
  if (!unique.every(isBroadcastBannerName)) return false
  const assets = await db.mediaAsset.findMany({ where: { name: { in: unique } }, select: { name: true, size: true, mimeType: true } })
  return unique.every((name) => {
    const asset = assets.find((entry) => entry.name === name)
    return !!asset && asset.size > 0 && asset.size <= BROADCAST_BANNER_MAX_BYTES && broadcastBannerMime(asset.mimeType)
      && name.endsWith(asset.mimeType === 'image/jpeg' ? '.jpg' : '.png')
  })
}

/**
 * Absolute https address builder for mailing images on this site, or null when the site URL is
 * not https (an email must not load images over http).
 */
export function mailImageSrc(siteUrl: string): ((asset: string) => string) | null {
  try {
    const base = new URL(siteUrl)
    if (base.protocol !== 'https:' || base.username || base.password) return null
    // Same public path as lib/media-asset-store.ts mediaPath (names are validated, URL-safe).
    return (asset) => new URL(`/api/media/${asset}`, base).href
  } catch {
    return null
  }
}
