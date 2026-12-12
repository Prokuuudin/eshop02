import { describe, expect, it } from 'vitest'
import { attemptLabelKey } from './history-labels'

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
