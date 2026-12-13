import 'server-only'

import { createHash } from 'node:crypto'
import type { ScheduledMailing } from '@/generated/prisma/client'
import { getBroadcastRecipients, getScheduledSubscriptions } from '@/lib/admin/broadcast-audience'
import { BROADCAST_BANNER_MAX_BYTES, broadcastBannerMime, isBroadcastBannerName } from '@/lib/broadcast-banner'
import { validateUploadedImage } from '@/lib/image-upload-validation'
import { lockMediaAssets } from '@/lib/media-asset-store'
import { prisma, type ExtendedTransactionClient } from '@/lib/prisma'
import { prepareAccountCampaign } from './prepare-accounts'
import { prepareBroadcastCampaign } from './prepare-broadcast'
import { documentImageAssets } from './document'
import { accountBodyFromDraft, documentForSend } from './draft-send-model'
import { MAIL_SCENARIOS, SAVED_MAIL_LIMITS } from './saved-mail'
import { resolveScheduledAccounts } from './scheduled-audience'
import { scheduledAudience } from './scheduled-input'
import { scheduleContent, scheduledAudienceAccess, ScheduleError } from './scheduled-store'
import type { CampaignPlan } from './campaign'

export async function prepareScheduledCampaign(tx: ExtendedTransactionClient, mailing: ScheduledMailing): Promise<CampaignPlan> {
  const audience = scheduledAudience.safeParse(mailing.audience)
  const scenario = MAIL_SCENARIOS.find(value => value === mailing.scenario)
  if (mailing.snapshotVersion !== 1 || !scenario || !audience.success || scheduledAudienceAccess(audience.data) !== mailing.access) {
    throw new ScheduleError(400, 'invalid_snapshot')
  }
  const content = scheduleContent(scenario, mailing.content, audience.data)
  const selector = audience.data
  const limit = SAVED_MAIL_LIMITS.recipients
  let prepared
  if (selector.kind === 'accounts_manual' || selector.kind === 'accounts_all' || selector.kind === 'accounts_segment') {
    const selection = await resolveScheduledAccounts(tx, selector, content)
    if (selection.overLimit) throw new ScheduleError(400, 'too_many_recipients')
    if (!selection.ids.length) throw new ScheduleError(400, 'no_recipients')
    await publishAssets(tx, mailing.taskId, [
      ...(content.channel === 'app' ? [] : documentImageAssets(content.document)),
      ...(content.channel !== 'email' && content.card.image ? [content.card.image] : []),
    ])
    prepared = await prepareAccountCampaign(accountBodyFromDraft({
      ...content, audience: { kind: 'accounts', userIds: selector.kind === 'accounts_manual' ? selector.ids : selection.ids },
    }), tx)
  } else {
    const subscriptions = selector.kind === 'subscribers_manual' ? await getScheduledSubscriptions(tx, { ids: selector.ids }) : null
    const recipients = subscriptions ? subscriptions.map(({ address }) => ({ email: address, firstName: '', lastName: '' }))
      : await getBroadcastRecipients(selector.kind === 'broadcast_list' ? { list: selector.list }
        : { segment: selector.kind === 'broadcast_segment' && selector.segment !== 'all' ? selector.segment : undefined }, limit + 1, tx)
    if (recipients.length > limit) throw new ScheduleError(400, 'too_many_recipients')
    if (!recipients.length) throw new ScheduleError(400, 'no_recipients')
    await publishAssets(tx, mailing.taskId, documentImageAssets(content.document))
    prepared = await prepareBroadcastCampaign({ recipients, subject: content.subject, content: documentForSend(content.document) }, tx)
    if (prepared.kind === 'ready') {
      if (selector.kind === 'broadcast_list') prepared.plan.audience = { kind: 'list', key: selector.list }
      if (selector.kind === 'broadcast_segment') prepared.plan.audience = { kind: 'segment', key: selector.segment }
      if (subscriptions) {
        const byAddress = new Map(subscriptions.map(row => [row.address, row.id]))
        for (const job of prepared.plan.jobs) {
          const address = job.email
          const subscriptionId = address && byAddress.get(address)
          if (job.channel !== 'email' || !address || !subscriptionId) throw new ScheduleError(400, 'invalid_snapshot')
          job.subscriberId = subscriptionId
          job.eligible = async () => {
            const rows = await getScheduledSubscriptions(prisma, { ids: [subscriptionId] })
            return rows[0]?.address === address ? null : 'not_eligible'
          }
        }
      }
    }
  }
  if (prepared.kind !== 'ready') {
    const code = prepared.kind === 'failure' && typeof prepared.body.error === 'string' ? prepared.body.error : 'invalid_snapshot'
    throw new ScheduleError(400, code)
  }
  if (!prepared.plan.jobs.some(job => !job.excludedReason)) throw new ScheduleError(400, 'no_recipients')
  return prepared.plan
}

async function publishAssets(tx: ExtendedTransactionClient, taskId: string, names: string[]) {
  const shared = await tx.scheduledMailingAsset.findMany({ where: { taskId } })
  const locked = await lockMediaAssets(tx, shared.map(asset => asset.assetName))
  if (shared.some(asset => !locked.some(row => row.name === asset.assetName && row.sha256 === asset.sha256
    && row.size === asset.size && row.mimeType === asset.mimeType))) throw new ScheduleError(400, 'asset_changed')
  const publicNames = new Set(shared.map(row => row.assetName))
  const privateNames = [...new Set(names)].filter(name => !publicNames.has(name))
  const images = await tx.scheduledMailingImage.findMany({ where: { taskId, name: { in: privateNames } } })
  if (images.length !== privateNames.length) throw new ScheduleError(400, 'asset_not_found')
  for (const image of images) {
    if (!isBroadcastBannerName(image.name) || !broadcastBannerMime(image.mimeType) || image.size > BROADCAST_BANNER_MAX_BYTES
      || image.size !== image.data.byteLength || validateUploadedImage(image.data, image.mimeType) !== image.mimeType
      || createHash('sha256').update(image.data).digest('hex') !== image.sha256) throw new ScheduleError(400, 'asset_changed')
    await tx.mediaAsset.create({ data: { name: image.name, mimeType: image.mimeType, size: image.size, data: image.data } })
  }
}
