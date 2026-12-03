'use client'

import React, { useId, useState } from 'react'
import Link from '@/components/LocalizedLink'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useTranslation } from '@/lib/use-translation'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type Props = {
  /** Which form the sign-up came from (stored as consent evidence). Same audience either way. */
  source: 'footer' | 'blog'
  className?: string
  submitLabel?: string
}

/**
 * Public newsletter sign-up (footer, blog). Uses the double opt-in endpoint: nothing is
 * subscribed until the person confirms the emailed link. The success message is the same for
 * every address and says to check the inbox, so it reveals nothing about the address.
 */
export default function NewsletterSignupForm({ source, className = '', submitLabel }: Props): React.ReactElement {
  const { t, language } = useTranslation()
  const id = useId()
  const [email, setEmail] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [sending, setSending] = useState(false)

  async function onSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setError('')
    setSuccess(false)
    if (!EMAIL_RE.test(email.trim())) {
      setError(t('newsletter.invalidEmail'))
      return
    }
    if (!consent) {
      setError(t('newsletter.consentRequired'))
      return
    }
    setSending(true)
    try {
      const res = await fetch('/api/newsletter/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), consent: true, lang: language, source }),
      })
      if (!res.ok) {
        setError(t(res.status === 429 ? 'newsletter.rateLimited' : 'newsletter.error'))
        return
      }
      setSuccess(true)
      setEmail('')
      setConsent(false)
    } catch {
      setError(t('newsletter.networkError'))
    } finally {
      setSending(false)
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className={`newsletter-form flex flex-col gap-2 ${className}`}>
      <div className="newsletter-form__row flex flex-col gap-2 sm:flex-row">
        <Input
          type="email"
          autoComplete="email"
          className="newsletter-form__input min-w-0 flex-1 bg-card"
          placeholder={t('newsletter.placeholder')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-label={t('newsletter.emailAria')}
          aria-invalid={Boolean(error)}
          aria-describedby={`${id}-status`}
        />
        <Button type="submit" disabled={sending} className="newsletter-form__submit shrink-0">
          {submitLabel ?? t('newsletter.submit')}
        </Button>
      </div>
      <div className="newsletter-form__consent flex items-start gap-2 text-left">
        <Checkbox id={`${id}-consent`} checked={consent} onCheckedChange={(v) => setConsent(v === true)} className="mt-0.5" />
        <label htmlFor={`${id}-consent`} className="newsletter-form__consent-label text-xs text-muted-foreground">
          {t('newsletter.consentPrefix')}
          <Link href="/privacy" className="underline">{t('newsletter.consentLinkLabel')}</Link>
        </label>
      </div>
      <div id={`${id}-status`} aria-live="polite" className="text-left">
        {error && <p className="newsletter-form__error text-sm text-red-600 dark:text-red-400">{error}</p>}
        {success && <p className="newsletter-form__success text-sm text-green-700 dark:text-green-400">{t('newsletter.checkEmail')}</p>}
      </div>
    </form>
  )
}
