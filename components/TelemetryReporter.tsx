'use client'

import { useEffect } from 'react'
import { useReportWebVitals } from 'next/web-vitals'
import { reportClientError, reportWebVital } from '@/lib/client-telemetry'

/**
 * First-party RUM: reports Core Web Vitals and uncaught client errors to
 * /api/telemetry (logged server-side). No third party, no cookies — a safety net
 * so production runtime issues are visible in the hosting logs.
 */
export default function TelemetryReporter(): null {
  useReportWebVitals((metric) => {
    reportWebVital({
      name: metric.name,
      value: metric.value,
      rating: metric.rating,
      path: window.location.pathname,
    })
  })

  useEffect(() => {
    const onError = (e: ErrorEvent): void => {
      reportClientError(e.error ?? e.message, window.location.pathname)
    }
    const onRejection = (e: PromiseRejectionEvent): void => {
      reportClientError(e.reason, window.location.pathname)
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])

  return null
}
