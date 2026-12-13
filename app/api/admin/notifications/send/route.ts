import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { executeCampaign, readCampaignRequest, replayCampaign } from '@/lib/mailings/campaign'
import { MailSendAssetError } from '@/lib/mailings/send-store'
import { loadDraftForSend, readDraftRef } from '@/lib/mailings/draft-send'
import { accountBodyFromDraft } from '@/lib/mailings/draft-send-model'
import { prepareAccountCampaign, type AccountCampaignInput } from '@/lib/mailings/prepare-accounts'

export const runtime = 'nodejs'

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const caller = await requireAdminPermission('marketing.manage')
    if (!caller || caller instanceof NextResponse || caller.platformRole !== 'admin') return caller instanceof NextResponse ? caller : NextResponse.json({ error: 'forbidden' }, { status: 403 })
    const raw = await req.json().catch(() => null) as AccountCampaignInput
    const attempt = raw?.dryRun === true ? null : readCampaignRequest({ request: req, user: caller }, 'accounts', raw)
    if (raw?.dryRun !== true && !attempt) return NextResponse.json({ error: 'invalid_idempotency_key' }, { status: 400 })
    if (attempt) {
      const replay = await replayCampaign(attempt)
      if (replay) return NextResponse.json(replay.body, { status: replay.status })
    }
    // Stage 4b: `draftId` + `draftRevision` send the saved draft at that revision; the request is
    // then built from the draft (never from the form) and runs every check below. Without them the
    // request is handled as before.
    const draftRef = readDraftRef(raw)
    if (draftRef === 'invalid') return NextResponse.json({ error: 'invalid_draft' }, { status: 400 })
    let body = raw
    if (draftRef) {
      if (raw?.dryRun === true) return NextResponse.json({ error: 'invalid_draft' }, { status: 400 })
      const loaded = await loadDraftForSend(draftRef, caller, 'accounts')
      if (!loaded.ok) {
        const raced = attempt ? await replayCampaign(attempt) : null
        return NextResponse.json(raced?.body ?? loaded.body, { status: raced?.status ?? loaded.status })
      }
      body = accountBodyFromDraft(loaded.content) as AccountCampaignInput
    }
    const prepared = await prepareAccountCampaign(body)
    if (prepared.kind === 'failure') return NextResponse.json(prepared.body, { status: prepared.status })
    if (prepared.kind === 'preview') return NextResponse.json(prepared.body)
    if (!attempt) return NextResponse.json({ error: 'invalid_idempotency_key' }, { status: 400 })
    const result = await executeCampaign(attempt, { ...prepared.plan, draft: draftRef })
    return NextResponse.json(result.body, { status: result.status })
  } catch (error) {
    if (error instanceof MailSendAssetError) return NextResponse.json({ error: error.code }, { status: 400 })
    logApiError('mail_campaign_notification_failed')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
