import { describe, expect, it, vi } from 'vitest'
import {
  CHUNK_ERROR_RELOAD_TTL_MS,
  isChunkLoadError,
  recoverFromChunkLoadError,
} from './chunk-error-recovery'

const memoryStorage = (): Pick<Storage, 'getItem' | 'setItem'> => {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
}

describe('chunk error recovery', () => {
  it.each([
    new Error('Loading chunk 931 failed'),
    new Error('Failed to fetch dynamically imported module: /_next/static/chunks/app.js'),
    Object.assign(new Error('request failed'), { name: 'ChunkLoadError' }),
  ])('recognizes frontend chunk failures', (error) => {
    expect(isChunkLoadError(error)).toBe(true)
  })

  it('reloads once during the TTL and permits recovery again after it expires', () => {
    const storage = memoryStorage()
    const reload = vi.fn()
    let now = 1_000_000
    const context = { pathname: '/lv/account', storage, reload, now: () => now }
    const error = new Error('Loading chunk 931 failed')

    expect(recoverFromChunkLoadError(error, context)).toBe(true)
    expect(recoverFromChunkLoadError(error, context)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)

    now += CHUNK_ERROR_RELOAD_TTL_MS
    expect(recoverFromChunkLoadError(error, context)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('does not reload when it cannot persist the loop-prevention marker', () => {
    const reload = vi.fn()
    const storage = {
      getItem: () => null,
      setItem: () => { throw new Error('storage unavailable') },
    }

    expect(recoverFromChunkLoadError(new Error('ChunkLoadError'), {
      pathname: '/lv/account',
      storage,
      reload,
    })).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})
