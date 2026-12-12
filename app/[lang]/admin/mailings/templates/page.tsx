import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { allowedTemplateKinds } from '@/lib/mailings/saved-mail'
import { marketingAudiences } from '../mailing-model'
import TemplatesList from './TemplatesList'

/** «Шаблоны» of the mailings centre (stage 4c). The list comes from GET /api/admin/mailings/templates. */
export default async function MailingTemplatesPage(): Promise<React.ReactElement> {
  // As the centre itself (layout + page): marketing.manage. Every user of the centre reads all
  // templates; the API checks again which kinds the caller may change.
  const caps = mailingCapabilities(await getServerUser())
  if (!caps.canOpen) notFound()
  return (
    <TemplatesList editableKinds={allowedTemplateKinds(caps)}
      sendableKinds={[...(marketingAudiences(caps).length ? ['marketing' as const] : []), ...(caps.canNotify ? ['service' as const] : [])]} />
  )
}
