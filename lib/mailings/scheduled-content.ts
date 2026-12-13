import type { MailDraftContent } from './saved-mail'
import type { ScheduledAudience } from './scheduled-input'

export function isScheduledBroadcast(audience: ScheduledAudience): boolean {
  return audience.kind === 'broadcast_list' || audience.kind === 'broadcast_segment' || audience.kind === 'subscribers_manual'
}

/** A broadcast editor may retain inactive account-channel fields while switching audience. */
export function scheduledSnapshot(content: MailDraftContent, audience: ScheduledAudience): MailDraftContent {
  return isScheduledBroadcast(audience)
    ? { ...content, audience: null, channel: 'email', attachments: [], card: { title: '', message: '', image: '', link: '' } }
    : { ...content, audience: null }
}
