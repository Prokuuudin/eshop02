import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { checkNewsletterSignupLink, confirmNewsletterSignup, type NewsletterConfirmResult } from '@/lib/newsletter-store'
import { newsletterConfirmFormPage, newsletterLang, newsletterResultPage, type NewsletterLang } from '@/lib/newsletter-confirm-email'

export const runtime = 'nodejs'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TOKEN_RE = /^[a-f0-9]{64}$/u

const STATUS: Record<NewsletterConfirmResult | 'unavailable', number> = {
  confirmed: 200, invalid: 400, expired: 410, opted_out: 403, unavailable: 500,
}

function html(content: string, status: number): NextResponse {
  return new NextResponse(content, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
    },
  })
}

function result(lang: NewsletterLang, state: NewsletterConfirmResult | 'unavailable'): NextResponse {
  return html(newsletterResultPage(lang, state), STATUS[state])
}

function parse(source: { get(name: string): unknown }): { email: string; token: string; lang: NewsletterLang; valid: boolean } {
  const email = String(source.get('email') ?? '').trim().toLowerCase()
  const token = String(source.get('token') ?? '').trim()
  return { email, token, lang: newsletterLang(source.get('lang')), valid: EMAIL_RE.test(email) && TOKEN_RE.test(token) }
}

/**
 * The link from the confirmation email. GET only shows a button and changes nothing: mail
 * security scanners open links, and that must not confirm a subscription.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const { email, token, lang, valid } = parse(req.nextUrl.searchParams)
  if (!valid) return result(lang, 'invalid')
  try {
    const state = await checkNewsletterSignupLink(email, token)
    return state === 'valid' ? html(newsletterConfirmFormPage(lang, email, token), 200) : result(lang, state)
  } catch (error) {
    logApiError('[newsletter/confirm GET]', error)
    return result(lang, 'unavailable')
  }
}

/** The button: confirms once and records the subscription (lib/newsletter-store). */
export async function POST(req: NextRequest): Promise<Response> {
  let form: FormData | null = null
  try {
    form = await req.formData()
  } catch {
    // not a form post
  }
  const { email, token, lang, valid } = parse(form ?? new Map<string, unknown>())
  if (!valid) return result(lang, 'invalid')
  try {
    return result(lang, await confirmNewsletterSignup(email, token))
  } catch (error) {
    logApiError('[newsletter/confirm POST]', error)
    return result(lang, 'unavailable')
  }
}
