import Image from 'next/image'
import LocalizedLink from '@/components/LocalizedLink'
import { buttonVariants } from '@/components/ui/button'
import { resolveLanguage } from '@/lib/i18n-routing'
import { MAILINGS_PATH } from '../mailing-model'
import { mailingGuide } from './guide-content'

export default async function MailingsGuidePage({ params }: {
  params: Promise<{ lang: string }>
}): Promise<React.ReactElement> {
  const lang = resolveLanguage((await params).lang)
  const guide = mailingGuide(lang)
  const download = `/api/admin/mailings/guide/${lang}`
  return (
    <article className="mx-auto max-w-4xl space-y-8 pb-10">
      <header className="space-y-3">
        <LocalizedLink href={MAILINGS_PATH} className="text-sm underline underline-offset-4">{guide.back}</LocalizedLink>
        <h1 className="text-3xl font-bold">{guide.title}</h1>
        <p className="text-muted-foreground">{guide.intro} {guide.exampleData}</p>
        <div className="flex flex-wrap gap-2">
          <a className={buttonVariants({ variant: 'outline' })} href={`${download}/guide`} download>{guide.downloadGuide}</a>
          <a className={buttonVariants({ variant: 'outline' })} href={`${download}/memo`} download>{guide.downloadMemo}</a>
        </div>
      </header>
      <nav aria-label={guide.contents} className="rounded-lg border border-border p-4">
        <ul className="grid gap-2 text-sm sm:grid-cols-2">
          {[...guide.sections, { id: 'checklist', title: guide.memoTitle }].map(({ id, title }) => (
            <li key={id}><a href={`#${id}`} className="underline underline-offset-4">{title}</a></li>
          ))}
        </ul>
      </nav>
      {guide.sections.map(({ id, title, steps, figure }) => (
        <section key={id} id={id} className="scroll-mt-24 space-y-3">
          <h2 className="text-xl font-semibold">{title}</h2>
          <ol className="list-decimal space-y-2 pl-6 leading-relaxed">
            {steps.map(step => <li key={step}>{step}</li>)}
          </ol>
          {figure && (
            <figure className="space-y-2 pt-2">
              <Image src={figure.src} alt={title} width={1100} height={680} unoptimized className="h-auto w-full rounded-md border border-border" />
              <figcaption className="text-sm text-muted-foreground">{figure.caption}</figcaption>
            </figure>
          )}
        </section>
      ))}
      <section id="checklist" className="scroll-mt-24 space-y-4 rounded-lg border border-border p-5">
        <h2 className="text-xl font-semibold">{guide.memoTitle}</h2>
        {guide.memo.map(({ title, steps }) => (
          <div key={title} className="space-y-1">
            <h3 className="font-semibold">{title}</h3>
            <ul className="list-disc space-y-1 pl-6">
              {steps.map(step => <li key={step}>{step}</li>)}
            </ul>
          </div>
        ))}
      </section>
    </article>
  )
}
