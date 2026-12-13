import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdmin } from '@/lib/server-auth'
import { executeCampaign, readCampaignRequest, replayCampaign } from '@/lib/mailings/campaign'
import { loadDraftForSend, readDraftRef } from '@/lib/mailings/draft-send'
import { broadcastBodyFromDraft } from '@/lib/mailings/draft-send-model'
import { prepareBroadcastCampaign, type BroadcastCampaignInput } from '@/lib/mailings/prepare-broadcast'

export const runtime = 'nodejs'

export async function POST(request: NextRequest): Promise<Response> {
  const actor = await requireAdmin()
  if (actor instanceof NextResponse) return actor

  try {
    const raw = (await request.json()) as BroadcastCampaignInput
    const attempt = readCampaignRequest({ request, user: actor }, 'broadcast', raw)
    if (!attempt) return NextResponse.json({ error: 'invalid_idempotency_key' }, { status: 400 })
    const replay = await replayCampaign(attempt, true)
    if (replay) return NextResponse.json(replay.body, { status: replay.status })
    // Stage 4b: `draftId` + `draftRevision` send the saved draft at that revision; the request is
    // then built from the draft (never from the form) and runs every check below. Without them the
    // request is handled as before.
    const draftRef = readDraftRef(raw)
    if (draftRef === 'invalid') return NextResponse.json({ error: 'invalid_draft' }, { status: 400 })
    let body = raw
    if (draftRef) {
      const loaded = await loadDraftForSend(draftRef, actor, 'broadcast')
      if (!loaded.ok) {
        const raced = await replayCampaign(attempt, true)
        return NextResponse.json(raced?.body ?? loaded.body, { status: raced?.status ?? loaded.status })
      }
      body = broadcastBodyFromDraft(loaded.content) as BroadcastCampaignInput
    }
    const prepared = await prepareBroadcastCampaign(body)
    if (prepared.kind === 'failure') return NextResponse.json(prepared.body, { status: prepared.status })
    const result = await executeCampaign(attempt, { ...prepared.plan, draft: draftRef })
    return NextResponse.json(result.body, { status: result.status })
  } catch {
    logApiError('mail_campaign_broadcast_failed')
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
