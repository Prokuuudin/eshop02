import { redactTelemetryText } from '@/lib/telemetry-redaction'

type ErrorPayload = {
  type: 'error'
  message: string
  stack: string
  path: string
}

type VitalsPayload = {
  type: 'vitals'
  name: string
  value: number
  rating: string
  path: string
}

type TelemetryPayload = ErrorPayload | VitalsPayload

const ERROR_DEDUPE_TTL_MS = 30_000
const recentErrors = new Map<string, number>()

function sendTelemetry(payload: TelemetryPayload): void {
  try {
    const body = JSON.stringify(payload)

    try {
      if (
        typeof navigator !== 'undefined'
        && typeof navigator.sendBeacon === 'function'
        && navigator.sendBeacon('/api/telemetry', new Blob([body], { type: 'application/json' }))
      ) {
        return
      }
    } catch {
      // Fall through to fetch when Beacon is unavailable or rejects the payload.
    }

    if (typeof fetch === 'function') {
      void fetch('/api/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }).catch(() => {})
    }
  } catch {
    // Telemetry must never affect the error boundary or the application.
  }
}

const errorDetails = (error: unknown): { message: string; stack: string } => {
  try {
    if (error instanceof Error) {
      return { message: error.message || error.name, stack: error.stack ?? '' }
    }
    return { message: String(error ?? 'Unknown client error'), stack: '' }
  } catch {
    return { message: 'Unknown client error', stack: '' }
  }
}

export function reportClientError(error: unknown, path: string): boolean {
  try {
    const details = errorDetails(error)
    const payload: ErrorPayload = {
      type: 'error',
      message: redactTelemetryText(details.message, 500),
      stack: redactTelemetryText(details.stack, 2000),
      path: redactTelemetryText(path, 200),
    }
    const signature = `${payload.path}\n${payload.message}\n${payload.stack}`
    const now = Date.now()
    const previousReportAt = recentErrors.get(signature)

    if (previousReportAt !== undefined && now - previousReportAt < ERROR_DEDUPE_TTL_MS) {
      return false
    }

    recentErrors.set(signature, now)
    if (recentErrors.size > 100) {
      for (const [key, reportedAt] of recentErrors) {
        if (now - reportedAt >= ERROR_DEDUPE_TTL_MS) recentErrors.delete(key)
      }
      while (recentErrors.size > 100) {
        const oldestKey = recentErrors.keys().next().value as string | undefined
        if (!oldestKey) break
        recentErrors.delete(oldestKey)
      }
    }

    sendTelemetry(payload)
    return true
  } catch {
    return false
  }
}

export function reportWebVital(metric: {
  name: string
  value: number
  rating: string
  path: string
}): void {
  sendTelemetry({
    type: 'vitals',
    name: redactTelemetryText(metric.name, 40),
    value: metric.value,
    rating: redactTelemetryText(metric.rating, 20),
    path: redactTelemetryText(metric.path, 200),
  })
}
