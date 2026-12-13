import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { escapeHtml } from '@/lib/escape-html'
import { isLanguage } from '@/lib/i18n-routing'
import { requireAdminPermission } from '@/lib/server-auth'
import { mailingGuide } from '@/app/[lang]/admin/mailings/guide/guide-content'

const printStyle = `
  @page { size: A4; margin: 15mm; }
  body { margin: 2rem auto; max-width: 46rem; padding: 0 1rem; color: #172033; font: 15px/1.5 system-ui, sans-serif; }
  h1 { font-size: 1.8rem; line-height: 1.2; } h2 { font-size: 1.2rem; break-after: avoid; }
  li { margin-bottom: .35rem; } figure { margin: .8rem 0 1.2rem; break-inside: avoid; }
  img { display: block; max-width: 100%; max-height: 115mm; width: auto; height: auto; border: 1px solid #d6dae3; }
  figcaption { margin-top: .35rem; font-size: .9rem; }
  @media print { body { margin: 0; padding: 0; font-size: 11pt; } }
`

export async function GET(_request: Request, { params }: {
  params: Promise<{ lang: string; document: string }>
}): Promise<Response> {
  const user = await requireAdminPermission('marketing.manage')
  if (user instanceof Response) return user
  const { lang, document } = await params
  if (!isLanguage(lang) || (document !== 'guide' && document !== 'memo')) {
    return new Response(null, { status: 404 })
  }
  const guide = mailingGuide(lang)
  const isMemo = document === 'memo'
  const title = escapeHtml(isMemo ? guide.memoTitle : guide.title)
  const sections = isMemo ? guide.memo.map(section => ({ ...section, figure: null })) : guide.sections
  const body = await Promise.all(sections.map(async (section) => {
    const tag = isMemo ? 'ul' : 'ol'
    const steps = section.steps.map(step => `<li>${escapeHtml(step)}</li>`).join('')
    let image = ''
    if (section.figure) {
      const { id, caption } = section.figure
      const bytes = await readFile(join(process.cwd(), 'public', 'mailings-guide', lang, `${id}.jpg`))
      image = `<figure><img alt="${escapeHtml(section.title)}" src="data:image/jpeg;base64,${bytes.toString('base64')}"><figcaption>${escapeHtml(caption)}</figcaption></figure>`
    }
    return `<section><h2>${escapeHtml(section.title)}</h2><${tag}>${steps}</${tag}>${image}</section>`
  }))
  const intro = isMemo ? '' : `<p>${escapeHtml(guide.intro)} ${escapeHtml(guide.exampleData)}</p>`
  return new Response(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${printStyle}</style></head><body><main><h1>${title}</h1>${intro}${body.join('')}</main></body></html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': `attachment; filename="hairshoppro-mailings-${document}-${lang}.html"`,
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
