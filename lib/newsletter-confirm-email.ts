import { escapeHtml } from '@/lib/escape-html'
import type { NewsletterConfirmResult, NewsletterLinkState } from '@/lib/newsletter-store'

/**
 * Texts of the footer newsletter double opt-in: the confirmation email and the pages behind
 * its link. LV is the fallback language, as for the other client emails.
 */

export type NewsletterLang = 'lv' | 'ru' | 'en'

export function newsletterLang(value: unknown): NewsletterLang {
  return value === 'ru' || value === 'en' || value === 'lv' ? value : 'lv'
}

const ACCENT = '#0088C4'

const EMAIL = {
  lv: {
    subject: 'Apstipriniet jaunumu abonēšanu — Hairshop Pro',
    title: 'Apstipriniet abonēšanu',
    text: 'Lai saņemtu Hairshop Pro jaunumus un īpašos piedāvājumus uz šo e-pasta adresi, apstipriniet abonēšanu.',
    button: 'Apstiprināt abonēšanu',
    note: 'Saite ir derīga 48 stundas. Ja abonēšanu nepieprasījāt, ignorējiet šo e-pastu: bez apstiprinājuma jūs netiksiet pierakstīts.',
  },
  ru: {
    subject: 'Подтвердите подписку на новости — Hairshop Pro',
    title: 'Подтвердите подписку',
    text: 'Чтобы получать новости и специальные предложения Hairshop Pro на этот адрес, подтвердите подписку.',
    button: 'Подтвердить подписку',
    note: 'Ссылка действует 48 часов. Если вы не подписывались, просто проигнорируйте это письмо: без подтверждения подписка не оформляется.',
  },
  en: {
    subject: 'Confirm your newsletter subscription — Hairshop Pro',
    title: 'Confirm your subscription',
    text: 'To receive Hairshop Pro news and special offers at this address, please confirm your subscription.',
    button: 'Confirm subscription',
    note: 'The link is valid for 48 hours. If you did not ask to subscribe, ignore this email: without confirmation you will not be subscribed.',
  },
} as const

export function newsletterConfirmUrl(siteUrl: string, email: string, token: string, lang: NewsletterLang): string {
  const params = new URLSearchParams({ email: email.toLowerCase(), token, lang })
  return `${siteUrl.replace(/\/$/u, '')}/api/newsletter/confirm?${params.toString()}`
}

export function buildNewsletterConfirmEmail(lang: NewsletterLang, confirmUrl: string): { subject: string; html: string } {
  const t = EMAIL[lang]
  const url = escapeHtml(confirmUrl)
  const html = `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111827">`
    + `<h2 style="margin:0 0 12px">${escapeHtml(t.title)}</h2>`
    + `<p style="margin:0 0 20px;line-height:1.5">${escapeHtml(t.text)}</p>`
    + `<p style="margin:0 0 20px"><a href="${url}" style="display:inline-block;background:${ACCENT};color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">${escapeHtml(t.button)}</a></p>`
    + `<p style="margin:0;font-size:13px;line-height:1.5;color:#6b7280">${escapeHtml(t.note)}</p>`
    + `</div>`
  return { subject: t.subject, html }
}

type PageState = Exclude<NewsletterLinkState, 'valid'> | NewsletterConfirmResult | 'unavailable'

const PAGE = {
  lv: {
    confirmTitle: 'Apstipriniet abonēšanu',
    confirmText: 'Nospiediet pogu, lai sāktu saņemt jaunumus uz adresi',
    button: 'Apstiprināt abonēšanu',
    confirmed: ['Abonēšana apstiprināta', 'Paldies! Turpmāk jūs saņemsiet Hairshop Pro jaunumus un piedāvājumus.'],
    expired: ['Saites derīguma termiņš ir beidzies', 'Lūdzu, pierakstieties vēlreiz vietnes kājenē.'],
    invalid: ['Saite nav derīga', 'Saite ir nepareiza vai jau izmantota.'],
    opted_out: ['Abonēšana nav iespējama', 'Šai adresei jaunumu sūtīšana ir atslēgta. Lūdzu, sazinieties ar mums.'],
    unavailable: ['Pakalpojums īslaicīgi nav pieejams', 'Lūdzu, mēģiniet vēlāk.'],
  },
  ru: {
    confirmTitle: 'Подтвердите подписку',
    confirmText: 'Нажмите кнопку, чтобы получать новости на адрес',
    button: 'Подтвердить подписку',
    confirmed: ['Подписка подтверждена', 'Спасибо! Теперь вы будете получать новости и предложения Hairshop Pro.'],
    expired: ['Срок действия ссылки истёк', 'Пожалуйста, подпишитесь ещё раз внизу сайта.'],
    invalid: ['Ссылка недействительна', 'Ссылка неверна или уже использована.'],
    opted_out: ['Подписка невозможна', 'Для этого адреса рассылка отключена. Пожалуйста, свяжитесь с нами.'],
    unavailable: ['Сервис временно недоступен', 'Пожалуйста, попробуйте позже.'],
  },
  en: {
    confirmTitle: 'Confirm your subscription',
    confirmText: 'Press the button to start receiving news at',
    button: 'Confirm subscription',
    confirmed: ['Subscription confirmed', 'Thank you! You will now receive Hairshop Pro news and offers.'],
    expired: ['This link has expired', 'Please subscribe again at the bottom of the website.'],
    invalid: ['This link is invalid', 'The link is wrong or has already been used.'],
    opted_out: ['Subscription not possible', 'Newsletters are disabled for this address. Please contact us.'],
    unavailable: ['Service temporarily unavailable', 'Please try again later.'],
  },
} as const

function page(lang: NewsletterLang, title: string, body: string): string {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>`
    + `<body style="font-family:sans-serif;max-width:520px;margin:64px auto;padding:0 24px;color:#111827;text-align:center">${body}</body></html>`
}

/** Page behind the email link: one button that POSTs the confirmation (link scanners only GET). */
export function newsletterConfirmFormPage(lang: NewsletterLang, email: string, token: string): string {
  const t = PAGE[lang]
  return page(lang, t.confirmTitle, `<h1>${escapeHtml(t.confirmTitle)}</h1>`
    + `<p>${escapeHtml(t.confirmText)} <strong>${escapeHtml(email)}</strong>.</p>`
    + `<form method="post" action="/api/newsletter/confirm">`
    + `<input type="hidden" name="email" value="${escapeHtml(email)}"><input type="hidden" name="token" value="${escapeHtml(token)}"><input type="hidden" name="lang" value="${lang}">`
    + `<button type="submit" style="background:${ACCENT};color:#ffffff;border:0;border-radius:6px;padding:12px 20px;font-size:16px;font-weight:600;cursor:pointer">${escapeHtml(t.button)}</button>`
    + `</form>`)
}

export function newsletterResultPage(lang: NewsletterLang, state: PageState): string {
  const [title, text] = PAGE[lang][state]
  return page(lang, title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`)
}
