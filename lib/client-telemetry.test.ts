import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportClientError } from './client-telemetry'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('client telemetry', () => {
  it('redacts personal data and tokens before transmitting an error', async () => {
    const sendBeacon = vi.fn<(url: string | URL, data?: BodyInit | null) => boolean>(() => true)
    vi.stubGlobal('navigator', { sendBeacon })
    const error = new Error(
      'buyer@example.com phone=+371 20 123 456 cardNumber=123456 Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature ?access_token=raw-token',
    )

    expect(reportClientError(error, '/account/550e8400-e29b-41d4-a716-446655440000')).toBe(true)
    expect(sendBeacon).toHaveBeenCalledTimes(1)

    const body = sendBeacon.mock.calls[0]?.[1]
    expect(body).toBeInstanceOf(Blob)
    if (!(body instanceof Blob)) throw new Error('Expected telemetry to use a Blob payload')
    const transmitted = await body.text()
    expect(transmitted).not.toContain('buyer@example.com')
    expect(transmitted).not.toContain('+371 20 123 456')
    expect(transmitted).not.toContain('123456')
    expect(transmitted).not.toContain('eyJhbGciOiJIUzI1NiJ9.payload.signature')
    expect(transmitted).not.toContain('raw-token')
    expect(transmitted).not.toContain('550e8400-e29b-41d4-a716-446655440000')
  })

  it('deduplicates the same error across global and boundary reporters', () => {
    const sendBeacon = vi.fn(() => true)
    vi.stubGlobal('navigator', { sendBeacon })
    const error = new Error('Failed to fetch dynamically imported module')

    expect(reportClientError(error, '/lv/account')).toBe(true)
    expect(reportClientError(error, '/lv/account')).toBe(false)
    expect(sendBeacon).toHaveBeenCalledTimes(1)
  })

  it('does not throw when both telemetry transports are unavailable', () => {
    vi.stubGlobal('navigator', { sendBeacon: () => { throw new Error('blocked') } })
    vi.stubGlobal('fetch', () => { throw new Error('offline') })

    expect(() => reportClientError(new Error('boundary failure'), '/lv/account')).not.toThrow()
  })
})
