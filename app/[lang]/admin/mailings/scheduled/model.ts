import type { MailDraftContent, MailScenario } from '@/lib/mailings/saved-mail'
import type { ScheduledAudience, ScheduleTime } from '@/lib/mailings/scheduled-input'
import { resolveScheduleTime } from '@/lib/mailings/scheduled-time'
import type { useAdminLocale } from '@/lib/use-admin-locale'
import { mailErrorMessage } from '../editor/mail-editor-model'

export const SCHEDULE_API = '/api/admin/mailings/scheduled'
export type Translate = ReturnType<typeof useAdminLocale>['l']
export type Estimate = { recipients: number; email: number; app: number; overLimit: boolean }
export type Schedule = {
  taskId: string; name: string; revision: number; scenario: MailScenario; localTime: string; utcOffsetMinutes: number;
  channels: ('email' | 'app')[]; updatedAt: string; mailSendId: string | null;
  task: { status: string; dueAt: string; resultCode: string | null };
}
export type ScheduleDetail = Schedule & {
  content: MailDraftContent | null; audience: ScheduledAudience | null; draftId: string;
  privateImages: { name: string }[]; sharedAssets: { assetName: string }[];
}
export class ScheduleApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}
export async function scheduleRequest<T>(path = '', options?: RequestInit): Promise<T> {
  const res = await fetch(SCHEDULE_API + path, { cache: 'no-store', ...options })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ScheduleApiError(res.status, typeof data?.error === 'string' ? data.error : 'internal_error')
  if (!data) throw new ScheduleApiError(500, 'internal_error')
  return data as T
}
export function jsonBody(method: 'POST' | 'PATCH', body: object): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}
export function defaultAudience(content: MailDraftContent, scenario: MailScenario): ScheduledAudience {
  switch (content.audience?.kind) {
    case 'accounts': return { kind: 'accounts_manual', ids: content.audience.userIds ?? [] }
    case 'manual': return { kind: 'subscribers_manual', ids: [] }
    case 'segment': return { kind: 'broadcast_segment', segment: content.audience.segment ?? 'all' }
    case 'subscribers_no_account': return { kind: 'broadcast_list', list: 'subscribers_no_account' }
    case 'marketing_all': return { kind: 'broadcast_list', list: 'marketing_all' }
    default: return scenario === 'marketing' ? { kind: 'subscribers_manual', ids: [] } : { kind: 'accounts_manual', ids: [] }
  }
}
export function scheduleErrorText(code: string, l: Translate): string {
  switch (code) {
    case 'schedule_conflict': case 'draft_conflict': case 'schedule_create_conflict': case 'schedule_not_editable': case 'schedule_not_active':
      return l('Запись изменилась. Загрузите текущую версию и проверьте её перед повтором.', 'This record changed. Load and review the current version before trying again.', 'Ieraksts ir mainīts. Ielādējiet un pārbaudiet pašreizējo versiju pirms atkārtošanas.')
    case 'forbidden': case 'operator_forbidden': case 'unauthorized':
      return l('Для этого действия нужны действующие права отправителя.', 'This action requires current mailing permissions.', 'Šai darbībai nepieciešamas derīgas izsūtīšanas tiesības.')
    case 'not_found':
      return l('Расписание недоступно или запись больше не видна с вашими правами.', 'Scheduling is unavailable or your permissions no longer allow access to this record.', 'Plānošana nav pieejama vai jūsu tiesības vairs neļauj skatīt šo ierakstu.')
    case 'invalid_local_time': case 'nonexistent_local_time':
      return l('Такого местного времени в Риге нет. Выберите другое время.', 'This local time does not exist in Riga. Choose another time.', 'Šāds vietējais laiks Rīgā nepastāv. Izvēlieties citu laiku.')
    case 'offset_required': case 'invalid_offset':
      return l('Выберите, какое из двух вхождений времени использовать.', 'Choose which occurrence of this time to use.', 'Izvēlieties, kuru laika atkārtojumu izmantot.')
    case 'time_required': return l('Укажите дату и время отправки.', 'Set the sending date and time.', 'Norādiet nosūtīšanas datumu un laiku.')
    case 'time_in_past': return l('Выберите время в будущем.', 'Choose a future time.', 'Izvēlieties laiku nākotnē.')
    case 'invalid_email_content': return l('Проверьте тему и содержание письма.', 'Check the email subject and content.', 'Pārbaudiet e-pasta tēmu un saturu.')
    case 'invalid_card_content': return l('Заполните заголовок и текст карточки.', 'Enter the card title and message.', 'Ievadiet kartītes virsrakstu un tekstu.')
    case 'no_recipients': return l('Подходящих получателей нет.', 'There are no eligible recipients.', 'Nav piemērotu saņēmēju.')
    case 'too_many_recipients': return l('Не более 500 получателей. Сузьте выборку.', 'The limit is 500 recipients. Narrow the audience.', 'Atļauti ne vairāk kā 500 saņēmēji. Sašauriniet auditoriju.')
    case 'interrupted': return l('Выполнение прервано. Проверьте фактические результаты в истории.', 'Execution was interrupted. Check the actual results in history.', 'Izpilde pārtraukta. Pārbaudiet faktiskos rezultātus vēsturē.')
    case 'missed': return l('Прошло более 30 минут. Перенесите, отмените или запустите вручную.', 'More than 30 minutes have passed. Reschedule, cancel or send now.', 'Pagājušas vairāk nekā 30 minūtes. Pārceliet, atceliet vai sūtiet tagad.')
    case 'retry_1': case 'retry_2': return l('Подготовка временно не удалась. Система повторит проверку.', 'Preparation temporarily failed. The system will try again.', 'Sagatavošana īslaicīgi neizdevās. Sistēma mēģinās vēlreiz.')
    case 'asset_changed': return l('Материалы изменились. Проверьте изображения и вложения.', 'Materials changed. Check the images and attachments.', 'Materiāli ir mainīti. Pārbaudiet attēlus un pielikumus.')
    case 'invalid_send_link': return l('Связь с отправкой не подтверждена. Проверьте историю.', 'The send link could not be verified. Check history.', 'Saikni ar nosūtīšanu nevarēja apstiprināt. Pārbaudiet vēsturi.')
    default: return mailErrorMessage({ error: code }, l)
  }
}

export type ResolvedScheduleTime = ReturnType<typeof resolveScheduleTime> | { error: 'time_in_past' }

/**
 * The chosen Riga time, or null while none is. The past is refused as on the server: instants are
 * compared, whatever zone the browser is in.
 */
export function scheduleTimeState(time: ScheduleTime, now: number): ResolvedScheduleTime | null {
  if (!time.localTime) return null
  const resolved = resolveScheduleTime(time)
  return 'dueAt' in resolved && resolved.dueAt.getTime() <= now ? { error: 'time_in_past' } : resolved
}

export type ScheduleAction = 'created' | 'reschedule' | 'cancel' | 'send_now'
/** How often an open Scheduled tab rechecks a mailing the worker is about to run or is running. */
export const SCHEDULE_POLL_MS = 15_000

/** Confirmation shown after the operator's action succeeds; the worker sends later, outside this page. */
export function scheduleActionNotice(action: ScheduleAction, localTime: string, l: Translate): string {
  const time = localTime.replace('T', ' ')
  switch (action) {
    case 'created': return l(
      `Рассылка запланирована на ${time} по Риге. Отправка начнётся автоматически, эту страницу можно закрыть. Итог появится во вкладке «Запланированные» и в «Истории».`,
      `The mailing is scheduled for ${time} Riga time. Sending starts automatically, you can close this page. The outcome will appear in the Scheduled tab and in History.`,
      `Izsūtne ieplānota ${time} pēc Rīgas laika. Sūtīšana sāksies automātiski, šo lapu var aizvērt. Rezultāts parādīsies cilnē «Ieplānotās» un «Vēsturē».`)
    case 'send_now': return l(
      'Рассылка поставлена в очередь. Отправка начнётся в течение нескольких минут. Результат появится здесь, страница обновляется сама.',
      'The mailing is queued. Sending starts within a few minutes. The outcome will appear here, the page refreshes itself.',
      'Izsūtne ievietota rindā. Sūtīšana sāksies dažu minūšu laikā. Rezultāts parādīsies šeit, lapa atjaunojas pati.')
    case 'reschedule': return l(
      `Новое время отправки: ${time} по Риге.`,
      `New sending time: ${time} Riga time.`,
      `Jaunais sūtīšanas laiks: ${time} pēc Rīgas laika.`)
    case 'cancel': return l(
      'Рассылка отменена и не будет отправлена. Исходный черновик снова доступен для редактирования.',
      'The mailing is cancelled and will not be sent. The original draft is editable again.',
      'Izsūtne atcelta un netiks nosūtīta. Sākotnējo melnrakstu atkal var rediģēt.')
  }
}

/** True while the worker is due to pick the task up or is running it, so the open page keeps checking. */
export function awaitingWorker(task: { status: string; dueAt: string }, queuedNow: boolean, now: number): boolean {
  return task.status === 'running' || (task.status === 'scheduled' && (queuedNow || Date.parse(task.dueAt) <= now))
}

export function scheduleStatus(status: string, l: Translate): string {
  switch (status) {
    case 'scheduled': return l('Запланирована', 'Scheduled', 'Ieplānota')
    case 'running': return l('Выполняется', 'Running', 'Notiek izpilde')
    case 'missed': return l('Пропущена', 'Missed', 'Nokavēta')
    case 'cancelled': return l('Отменена', 'Cancelled', 'Atcelta')
    case 'finished': return l('Завершена', 'Finished', 'Pabeigta')
    default: return l('Требует внимания', 'Needs attention', 'Jāpārbauda')
  }
}
