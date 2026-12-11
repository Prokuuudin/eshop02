export const BROADCAST_BANNER_MAX_BYTES = 1024 * 1024
export const BROADCAST_BANNER_ACCEPT = 'image/jpeg,image/png'
export const BROADCAST_BANNER_ALT_MAX_LENGTH = 200
export const BROADCAST_BANNER_URL_MAX_LENGTH = 2048
export const BROADCAST_BANNER_PREFIX = 'broadcast-banner-'

export type BroadcastBanner = { name: string; alt: string; link: string }

export function isBroadcastBannerName(name: string): boolean {
  return /^broadcast-banner-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:jpg|png)$/.test(name)
}

export function broadcastBannerMime(mime: string): mime is 'image/jpeg' | 'image/png' {
  return mime === 'image/jpeg' || mime === 'image/png'
}

export function broadcastBannerLink(value: string): string | null {
  const link = value.trim()
  if (!link) return ''
  if (link.length > BROADCAST_BANNER_URL_MAX_LENGTH || !/^https:\/\//i.test(link) || /[\s\\]/.test(link)) {
    return null
  }
  try {
    const url = new URL(link)
    return url.username || url.password ? null : url.href
  } catch {
    return null
  }
}
