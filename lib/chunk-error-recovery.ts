const CHUNK_ERROR_PATTERN =
  /(?:ChunkLoadError|Loading (?:CSS )?chunk .* failed|Failed to (?:fetch dynamically imported module|load chunk)|Importing a module script failed|error loading dynamically imported module)/i

export const CHUNK_ERROR_RELOAD_TTL_MS = 5 * 60 * 1000

type RecoveryStorage = Pick<Storage, 'getItem' | 'setItem'>

interface ChunkErrorRecoveryContext {
  pathname: string
  storage: RecoveryStorage
  reload: () => void
  now?: () => number
}

const errorText = (error: unknown): string => {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error ?? '')
}

export const isChunkLoadError = (error: unknown): boolean => CHUNK_ERROR_PATTERN.test(errorText(error))

/**
 * Reloads once per route and recovery window. A timestamp replaces the old permanent
 * session marker, so a later deployment can recover without allowing a reload loop.
 */
export function recoverFromChunkLoadError(
  error: unknown,
  context?: ChunkErrorRecoveryContext,
): boolean {
  if (!isChunkLoadError(error)) return false

  const browserContext: ChunkErrorRecoveryContext | undefined = context ?? (
    typeof window === 'undefined'
      ? undefined
      : {
          pathname: window.location.pathname,
          storage: window.sessionStorage,
          reload: () => window.location.reload(),
        }
  )
  if (!browserContext) return false

  try {
    const key = `eshop_chunk_reload_once:${browserContext.pathname}`
    const now = (browserContext.now ?? Date.now)()
    const previousReloadAt = Number(browserContext.storage.getItem(key))

    if (
      Number.isFinite(previousReloadAt)
      && previousReloadAt > 0
      && now - previousReloadAt < CHUNK_ERROR_RELOAD_TTL_MS
    ) {
      return false
    }

    browserContext.storage.setItem(key, String(now))
    browserContext.reload()
    return true
  } catch {
    // Without a working marker we cannot guarantee loop prevention, so do not reload.
    return false
  }
}
