import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { sendCampaignEmailOnce } from '@/lib/mailer'
import { getSiteUrl } from '@/lib/site-url'
import { prisma } from '@/lib/prisma'
import { mailingCapabilities } from '@/lib/mailings/capabilities'
import { documentHasText, documentImageAssets, parseMailDocument } from '@/lib/mailings/document'
import { mailImageSrc, verifyMailImages } from '@/lib/mailings/document-assets'
import { MAIL_SCENARIOS, parseMailTemplateContent, type MailScenario } from '@/lib/mailings/saved-mail'
import { readBody } from '@/lib/mailings/saved-mail-http'
import { executeCampaign, readCampaignRequest, replayCampaign, type CampaignGroup } from '@/lib/mailings/campaign'
import { activeTestAddress } from '@/lib/mailings/test-addresses'
import { TEST_SEND_LIMITS, buildTestLetter } from '@/lib/mailings/test-letter'

export const runtime = 'nodejs'

/** A test whose letter may or may not have left: another one needs the operator's confirmation. */
const UNSETTLED = ['pending', 'started', 'smtp_unknown'] as const

function allowed(user: Parameters<typeof mailingCapabilities>[0], scenario: MailScenario): boolean {
  const caps = mailingCapabilities(user)
  return scenario === 'marketing' ? caps.canMarketingEmail : caps.canNotify
}

const outcome = (groups: CampaignGroup[]) => {
  const group = groups.find(entry => entry.channel === 'email')
  return { status: group?.status ?? 'not_started', reason: group?.reason ?? null }
}

/**
 * «Отправить тестовое письмо» (stage 5c): the letter of the editor, as it is now (saved or not),
 * to exactly one address the operator has on the allowlist. It never reads or changes a draft,
 * consents or account cards. Marketing needs marketing.manage + users.manage, a service letter
 * marketing.manage + platform admin, as the send routes. Cross-site requests are refused by proxy.ts.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const actor = await requireAdminPermission('marketing.manage')
  if (actor instanceof NextResponse) return actor
  try {
    const body = await readBody(request)
    if (!body) return NextResponse.json({ error: 'invalid_body' }, { status: 400 })
    const scenario = body.scenario as MailScenario
    if (!MAIL_SCENARIOS.includes(scenario)) return NextResponse.json({ error: 'invalid_scenario' }, { status: 400 })
    if (!allowed(actor, scenario)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    if (body.accountPromo !== undefined && typeof body.accountPromo !== 'boolean') {
      return NextResponse.json({ error: 'invalid_body' }, { status: 400 })
    }
    const accountPromo = scenario === 'marketing' && body.accountPromo === true
    if (accountPromo && !mailingCapabilities(actor).canNotify) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    const attempt = readCampaignRequest({ request, user: actor }, 'test', body)
    if (!attempt) return NextResponse.json({ error: 'invalid_idempotency_key' }, { status: 400 })
    // The same key returns the stored result: an unknown SMTP outcome is never sent again.
    const replay = await replayCampaign(attempt)
    if (replay) return NextResponse.json(replay.body, { status: replay.status })

    if (typeof body.testAddressId !== 'string' || !body.testAddressId) return NextResponse.json({ error: 'test_address_required' }, { status: 400 })
    const target = await activeTestAddress(body.testAddressId, actor.id)
    if (!target) return NextResponse.json({ error: 'test_address_not_allowed' }, { status: 403 })
    const confirmAfterUnknown = body.confirmAfterUnknown === true

    const parsed = parseMailTemplateContent(scenario === 'marketing' ? 'marketing' : 'service', body.content)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error, path: parsed.path, reason: parsed.reason }, { status: 400 })
    const document = parseMailDocument(parsed.content.document)
    if (!document.ok) return NextResponse.json({ error: document.error, path: document.path, reason: document.reason, max: document.max }, { status: 400 })
    const doc = document.doc
    if (!documentHasText(doc)) return NextResponse.json({ error: 'body_required' }, { status: 400 })
    const subject = parsed.content.subject.trim()
    if (!subject) return NextResponse.json({ error: 'subject_required' }, { status: 400 })
    if (!await verifyMailImages(documentImageAssets(doc))) return NextResponse.json({ error: 'invalid_image_asset' }, { status: 400 })
    const siteUrl = getSiteUrl()
    const assetSrc = mailImageSrc(siteUrl)
    if (documentImageAssets(doc).length && !assetSrc) return NextResponse.json({ error: 'image_https_unavailable' }, { status: 503 })
    const built = buildTestLetter({ subject, doc, type: parsed.content.type, accountPromo, siteUrl, assetSrc: assetSrc ?? (() => '') })
    if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 })
    const letter = built.letter

    const result = await executeCampaign(attempt, {
      scenario, access: scenario === 'marketing' ? 'marketing_email' : 'notify', channels: ['email'],
      audience: { kind: 'test', key: target.id },
      // The account card is not part of a test letter: it is neither sent nor kept.
      content: { ...parsed.content, subject, document: doc, card: { title: '', message: '', image: '', link: '' } },
      preview: { html: letter.html, text: letter.text }, attachments: [],
      jobs: [{
        channel: 'email', email: target.address,
        // The allowlist is read again right before SMTP: a revoked address receives nothing.
        eligible: async () => (await activeTestAddress(target.id, actor.id)) ? null : 'test_address_revoked',
        submit: async (correlationId, check) => {
          await check()
          return sendCampaignEmailOnce(target.address, letter.subject, letter.html, { correlationId, text: letter.text })
        },
      }],
      guard: async tx => {
        // One operator at a time, so two keys cannot pass the limits together.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(602522, hashtext(${actor.id}))`
        const since = new Date(Date.now() - TEST_SEND_LIMITS.windowMs)
        const toAddress = { kind: 'test' as const, actorId: actor.id, snapshot: { path: ['audience', 'key'], equals: target.id } }
        const [byOperator, byAddress, last] = await Promise.all([
          tx.mailSend.count({ where: { kind: 'test', actorId: actor.id, createdAt: { gte: since } } }),
          tx.mailSend.count({ where: { ...toAddress, createdAt: { gte: since } } }),
          tx.mailSend.findFirst({ where: toAddress, orderBy: { createdAt: 'desc' }, select: { id: true, deliveries: { select: { status: true } } } }),
        ])
        if (byOperator >= TEST_SEND_LIMITS.perOperator || byAddress >= TEST_SEND_LIMITS.perAddress) {
          return { status: 429, body: { error: 'test_rate_limited', windowMinutes: TEST_SEND_LIMITS.windowMs / 60_000 } }
        }
        if (!confirmAfterUnknown && last?.deliveries.some(row => (UNSETTLED as readonly string[]).includes(row.status))) {
          return { status: 409, body: { error: 'previous_test_unknown', sendId: last.id } }
        }
        return null
      },
      response: groups => ({ test: true, subject: letter.subject, ...outcome(groups) }),
    })
    return NextResponse.json(result.body, { status: result.status })
  } catch {
    logApiError('mail_test_send_failed')
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}

/** The operator's own recent test letters: kept apart from campaigns and their counts. */
export async function GET(): Promise<Response> {
  const actor = await requireAdminPermission('marketing.manage')
  if (actor instanceof NextResponse) return actor
  const caps = mailingCapabilities(actor)
  if (!caps.canMarketingEmail && !caps.canNotify) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const rows = await prisma.mailSend.findMany({
    where: { kind: 'test', actorId: actor.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: TEST_SEND_LIMITS.recent,
    select: { id: true, createdAt: true, subject: true, scenario: true, status: true, deliveries: { select: { status: true, reason: true, emailMask: true } } },
  })
  return NextResponse.json({
    tests: rows.map(({ deliveries, ...row }) => ({ ...row, delivery: deliveries[0] ?? null })),
    limits: { windowMinutes: TEST_SEND_LIMITS.windowMs / 60_000, perOperator: TEST_SEND_LIMITS.perOperator, perAddress: TEST_SEND_LIMITS.perAddress },
  })
}
