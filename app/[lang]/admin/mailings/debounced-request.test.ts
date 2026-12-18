import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { debouncedRequest } from './debounced-request'

describe('debouncedRequest', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('waits for the pause and sends nothing for a change replaced within it', async () => {
    const run = vi.fn(async () => 1)
    const settle = vi.fn()
    const cancel = debouncedRequest(run, 400, settle)
    await vi.advanceTimersByTimeAsync(399)
    cancel()
    debouncedRequest(run, 400, settle)
    await vi.advanceTimersByTimeAsync(399)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)
    expect(settle.mock.calls).toEqual([[{ value: 1 }]])
  })

  it('aborts a replaced request and drops its late answer, whatever order the answers come in', async () => {
    const settle = vi.fn()
    const signals: AbortSignal[] = []
    // A request that ignores the abort: its answer still arrives, after the newer one.
    const answer = (value: string, after: number) => (signal: AbortSignal) => {
      signals.push(signal)
      return new Promise<string>((resolve) => { setTimeout(() => resolve(value), after) })
    }
    const cancel = debouncedRequest(answer('old', 1000), 400, settle)
    await vi.advanceTimersByTimeAsync(400)
    cancel()
    debouncedRequest(answer('new', 10), 400, settle)
    await vi.advanceTimersByTimeAsync(5000)
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
    expect(settle.mock.calls).toEqual([[{ value: 'new' }]])
  })

  it('reports a failure, but not that of a cancelled request', async () => {
    const settle = vi.fn()
    const failure = new Error('offline')
    const fail = () => new Promise<never>((_, reject) => { setTimeout(() => reject(failure), 100) })
    const cancel = debouncedRequest(fail, 0, settle)
    await vi.advanceTimersByTimeAsync(50)
    cancel()
    await vi.advanceTimersByTimeAsync(100)
    expect(settle).not.toHaveBeenCalled()
    debouncedRequest(fail, 0, settle)
    await vi.advanceTimersByTimeAsync(100)
    expect(settle.mock.calls).toEqual([[{ error: failure }]])
  })
})
