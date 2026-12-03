import crypto from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { gcExpiredNewsletterSignups, newsletterSignupSource, requestNewsletterSignup } from '@/lib/newsletter-store'
import { buildNewsletterConfirmEmail, newsletterConfirmUrl, newsletterLang } from '@/lib/newsletter-confirm-email'
import { sendEmail } from '@/lib/mailer'
import { getSiteUrl } from '@/lib/site-url'
import { checkRateLimit, gcRateLimitStore } from '@/lib/rate-limit'
import { getClientIp } from '@/lib/request-ip'

export const runtime = 'nodejs'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const EMAIL_MAX_LENGTH = 160
// Confirmation emails go to an address nobody has verified yet. Besides the per-IP limit:
// at most 3 per address a day (no mail-bombing one inbox) and 100 an hour in total (no mass
// sending from many IPs).
const ADDRESS_LIMIT = { windowMs: 24 * 60 * 60 * 1000, maxAttempts: 3 }
const GLOBAL_LIMIT = { windowMs: 60 * 60 * 1000, maxAttempts: 100 }

function rateLimited(resetAt: number): NextResponse {
  return NextResponse.json(
    { ok: false, error: 'rate_limited', resetAt },
    { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))) } },
  )
}

/**
 * Footer newsletter, step 1 of the double opt-in: sends a one-time confirmation link. Nothing
 * is subscribed until the link is confirmed (app/api/newsletter/confirm). The answer is the
 * same whether an email was sent or not (already subscribed, opted out, address limit), so
 * the form does not reveal anything about an address.
 */
export async function POST(req: NextRequest): Promise<Response> {
  try {
    if (Math.random() < 0.05) {
      void gcRateLimitStore()
      void Promise.resolve().then(() => gcExpiredNewsletterSignups()).catch((error) => logApiError('[newsletter/subscribe] gc', error))
    }

    const ip = getClientIp(req)
    const rl = await checkRateLimit(`newsletter:${ip}`)
    if (rl.limited) return rateLimited(rl.resetAt)

    const body = (await req.json()) as { email?: string; consent?: boolean; lang?: unknown; source?: unknown }
    const email = body.email?.trim() ?? ''

    if (!EMAIL_RE.test(email) || email.length > EMAIL_MAX_LENGTH) {
      return NextResponse.json({ ok: false, error: 'invalid_email' }, { status: 400 })
    }
    if (body.consent !== true) {
      return NextResponse.json({ ok: false, error: 'consent_required' }, { status: 400 })
    }
    const lang = newsletterLang(body.lang)
    const address = email.toLowerCase()

    const global = await checkRateLimit('newsletter-confirm:global', GLOBAL_LIMIT)
    if (global.limited) return rateLimited(global.resetAt)
    const addressHash = crypto.createHash('sha256').update(address).digest('hex').slice(0, 32)
    const perAddress = await checkRateLimit(`newsletter-confirm:${addressHash}`, ADDRESS_LIMIT)
    if (perAddress.limited) return NextResponse.json({ ok: true, status: 'confirmation_sent' })

    // Footer and blog forms share this endpoint and the same records: one sign-up per address.
    const signup = await requestNewsletterSignup(address, new Date(), newsletterSignupSource(body.source))
    if (signup.status === 'confirmation_required') {
      const mail = buildNewsletterConfirmEmail(lang, newsletterConfirmUrl(getSiteUrl(), address, signup.token, lang))
      try {
        // Service email (a consent request, not a mailing): addresses with an admin or
        // erasure opt-out were already left out by requestNewsletterSignup.
        await sendEmail(address, mail.subject, mail.html)
      } catch (error) {
        logApiError('[newsletter/subscribe] confirmation email failed', error)
        return NextResponse.json({ ok: false, error: 'send_failed' }, { status: 502 })
      }
    }
    return NextResponse.json({ ok: true, status: 'confirmation_sent' })
  } catch (error) {
    logApiError("[newsletter/subscribe]", error)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}
