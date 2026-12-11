import { redirect } from 'next/navigation'
import { localizePath, resolveLanguage } from '@/lib/i18n-routing'
import { MAILINGS_PATH, notificationRedirectQuery } from '../../mailings/mailing-model'

/**
 * The former notification broadcast page. Notifications are created in the mailings centre
 * now; old links and bookmarks land there with the notification scenario preselected. The
 * layout keeps the marketing.manage check, and the centre checks again.
 */
export default async function NotificationsSendRedirect({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<never> {
  const language = resolveLanguage((await params).lang)
  redirect(`${localizePath(MAILINGS_PATH, language)}?${notificationRedirectQuery(await searchParams)}`)
}
