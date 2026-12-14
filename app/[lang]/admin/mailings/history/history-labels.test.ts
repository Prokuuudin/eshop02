import { describe, expect, it } from 'vitest'
import { attemptLabelKey, historyOutcome } from './history-labels'

describe('attemptLabelKey', () => {
  it('names an attempt that never called SMTP as not started, not as a failure', () => {
    expect(attemptLabelKey({ outcome: 'failed_confirmed', errorCode: 'smtp_not_called' })).toBe('send_not_started')
  })

  it('keeps every other stored outcome as it is', () => {
    expect(attemptLabelKey({ outcome: 'failed_confirmed', errorCode: null })).toBe('failed_confirmed')
    expect(attemptLabelKey({ outcome: 'smtp_unknown' })).toBe('smtp_unknown')
    expect(attemptLabelKey({ outcome: null, errorCode: null })).toBeNull()
  })
})

describe('historyOutcome', () => {
  it('folds delivery statuses into the main results', () => {
    expect(historyOutcome([
      { status: 'smtp_accepted', count: 5 }, { status: 'app_created', count: 2 },
      { status: 'failed_confirmed', count: 1 }, { status: 'not_started', count: 1 },
      { status: 'smtp_unknown', count: 3 }, { status: 'pending', count: 1 }, { status: 'started', count: 1 },
      { status: 'skipped', count: 4 },
    ])).toEqual({ accepted: 5, posted: 2, failed: 2, unknown: 3, waiting: 2, skipped: 4 })
  })

  it('is all zero without groups', () => {
    expect(historyOutcome([])).toEqual({ accepted: 0, posted: 0, failed: 0, unknown: 0, waiting: 0, skipped: 0 })
  })
})
