'use client'

import React from 'react'
import NewsletterSignupForm from '@/components/NewsletterSignupForm'
import { useTranslation } from '@/lib/use-translation'

/** Blog sign-up: the same double opt-in newsletter as the footer (one audience, one record per address). */
export default function BlogSubscribeForm(): React.ReactElement {
  const { t } = useTranslation()
  return <NewsletterSignupForm source="blog" submitLabel={t('blog.subscribe')} className="mx-auto max-w-xl" />
}
