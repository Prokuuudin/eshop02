'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { NOTIFICATION_ACCENT } from '@/lib/mailings/render-email';
import { SERVICE_FILTERS, SERVICE_TYPES, type ServiceFilter, type ServiceNotificationType } from './mailing-model';
import { MailContentFields } from './editor/MailContentFields';
import { useMailDraft } from './editor/useMailDraft';
import { errorBlockIndex, mailErrorMessage } from './editor/mail-editor-model';
import { SendErrorNotice } from './SendFeedback';
import { CreateSchedule, ScheduleMode } from './scheduled/CreateSchedule';
import { useMailingScheduling } from './MailingsTabs';
import { needsHistoryCheck } from './send-feedback-model';
import { useAccountSend } from './useAccountSend';
import { useDraftPersistence, useLateBridge } from './useDraftPersistence';
import { serviceDraftContent, type DraftSeed, type OpenedDraft } from './draft-model';
import { DraftStatusBar, copyDraftName } from './DraftStatusBar';
import type { MailDocument } from '@/lib/mailings/document';
import { AccountChannelField, AccountRecipientPicker, channelLabel } from './AccountRecipientPicker';
import { AccountCardFields, AccountSendResultView, AttachmentsField } from './AccountCardFields';

const ID = 'mailing-service';

/**
 * «Служебное уведомление»: clients with an account, by their notification settings
 * (/api/admin/notifications/send with info/success/warning). Not for advertising: promo goes
 * through «Рекламная рассылка», which needs a marketing basis for every recipient.
 */
export function ServiceNotificationComposer({ start, opened, seed, active, onDraft }: {
    start: { type: ServiceNotificationType; filter: ServiceFilter }
    /** An opened saved draft of this scenario (stage 4b). */
    opened: OpenedDraft | null
    /** A new notification from a template (stage 4c): its content, no recipients. */
    seed: DraftSeed | null
    /** The scenario shown: only then is the form saved as a draft. */
    active: boolean
    onDraft: (id: string) => void
}): React.ReactElement {
    const { l } = useAdminLocale();
    const canSchedule = useMailingScheduling();
    const [planned, setPlanned] = useState(false);
    const [scheduling, setScheduling] = useState(false);
    const [type, setType] = useState<ServiceNotificationType>(start.type);
    // The administrator confirms each send is a service message (not a control: a reminder of the rule).
    const [confirmedService, setConfirmedService] = useState(false);
    const saved = opened?.content ?? seed?.content ?? null;
    const draft = useMailDraft(saved ? { subject: saved.subject, doc: saved.document as MailDocument } : undefined);
    const late = useLateBridge();
    const s = useAccountSend({
        type, draft, initialFilter: start.filter, active: true, draftSend: late.bridge,
        initial: saved ? { selectedIds: saved.audience?.userIds ?? [], channel: saved.channel, card: saved.card, attachments: saved.attachments } : undefined,
    });
    const content = useMemo(() => serviceDraftContent({
        subject: draft.subject, doc: draft.doc, type, channel: s.channel, card: s.card, attachments: s.attachments,
        userIds: [...s.selectedIds], filter: s.filter,
    }), [draft.subject, draft.doc, type, s.channel, s.card, s.attachments, s.selectedIds, s.filter]);
    const persistence = useDraftPersistence({
        scenario: 'notification', opened, seedName: seed?.name, content, active,
        warning: l(
            'Изменения ещё не сохранены в черновик. Уйти со страницы и потерять их?',
            'The changes are not saved to the draft yet. Leave the page and lose them?',
            'Izmaiņas vēl nav saglabātas melnrakstā. Pamest lapu un tās zaudēt?'
        ),
        copyName: (name) => copyDraftName(name, l),
    });
    useEffect(() => { late.connect(persistence.bridge); }, [late, persistence.bridge]);
    const draftId = persistence.state.id;
    useEffect(() => { if (draftId) onDraft(draftId); }, [draftId, onDraft]);
    const locked = s.sending || persistence.readonly || scheduling;

    const typeLabel = (value: ServiceNotificationType): string => ({
        info: l('Информация', 'Information', 'Informācija'),
        success: l('Успешно выполнено', 'Completed', 'Izpildīts'),
        warning: l('Важно / предупреждение', 'Important / warning', 'Svarīgi / brīdinājums'),
    })[value];
    const letters = s.preview ? (s.preview.emailAddresses ?? s.preview.email) : 0;
    const errorBlock = errorBlockIndex(s.sendError?.path);
    const hint = s.validation ?? (s.nothingDelivered ? { error: 'channel_empty' } : !confirmedService ? { error: 'service_confirm' } : null);
    const send = async () => {
        await s.send();
        setConfirmedService(false);
    };

    return (
        <div className="mailing-service space-y-5">
            <DraftStatusBar draft={persistence} idPrefix={ID} canTest />
            {canSchedule && !persistence.readonly && <ScheduleMode planned={planned} setPlanned={setPlanned} disabled={s.sending || scheduling} />}
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                {l(
                    'Только служебные сообщения: о заказах, аккаунте, работе магазина. Рекламу, акции и скидки отправляйте через «Рекламную рассылку» — она учитывает согласия на рекламу и отписки.',
                    'Service messages only: about orders, the account, how the shop works. Send advertising, promotions and discounts through «Marketing mailing» — it respects marketing consents and opt-outs.',
                    'Tikai servisa ziņas: par pasūtījumiem, kontu, veikala darbu. Reklāmu, akcijas un atlaides sūtiet ar «Reklāmas izsūtni» — tā ievēro piekrišanas reklāmai un atteikumus.'
                )}
            </p>

            <section aria-label={l('Получатели', 'Recipients', 'Saņēmēji')} className="space-y-4 rounded-md border border-border p-3">
                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1">
                        <label htmlFor={`${ID}-type`} className="block text-sm font-medium">{l('Тип уведомления', 'Notification type', 'Paziņojuma tips')}</label>
                        <Select value={type} disabled={locked} onValueChange={(v) => setType(v as ServiceNotificationType)}>
                            <SelectTrigger id={`${ID}-type`} className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                {SERVICE_TYPES.map((value) => <SelectItem key={value} value={value}>{typeLabel(value)}</SelectItem>)}
                            </SelectContent>
                        </Select>
                        <p className="text-xs text-muted-foreground">{l('Определяет цвет письма и значок карточки.', 'Sets the letter colour and the card icon.', 'Nosaka vēstules krāsu un kartītes ikonu.')}</p>
                    </div>
                    <AccountChannelField state={s} idPrefix={ID} disabled={locked} hint={l(
                        'Клиент получит уведомление только по каналам из своих настроек уведомлений; выбор канала только сужает доставку.',
                        'A client gets the notification only through channels in their notification settings; the channel choice only narrows delivery.',
                        'Klients saņem paziņojumu tikai pa kanāliem no saviem paziņojumu iestatījumiem; kanāla izvēle tikai sašaurina piegādi.'
                    )} />
                </div>
                <AccountRecipientPicker state={s} filters={SERVICE_FILTERS} idPrefix={ID} disabled={locked} />
            </section>

            {s.sendsEmail ? (
                <MailContentFields draft={draft} idPrefix={ID} disabled={locked} errorBlock={errorBlock} accent={NOTIFICATION_ACCENT[type]} unsubscribe={false} />
            ) : (
                <p className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                    {l('Выбран канал «Только личный кабинет»: письмо не отправляется.', 'The channel is «Account only»: no letter is sent.', 'Izvēlēts kanāls «Tikai konts»: vēstule netiek sūtīta.')}
                </p>
            )}
            {s.createsCard && <AccountCardFields state={s} draft={draft} idPrefix={ID} disabled={locked} />}
            <AttachmentsField state={s} disabled={locked} />

            <label htmlFor={`${ID}-confirm`} className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox id={`${ID}-confirm`} checked={confirmedService} disabled={locked} onCheckedChange={(v) => setConfirmedService(v === true)} className="mt-0.5" />
                <span>{l('Это служебное сообщение, а не реклама', 'This is a service message, not advertising', 'Šī ir servisa ziņa, nevis reklāma')}</span>
            </label>

            {canSchedule && planned ? <CreateSchedule draft={persistence} disabled={s.sending || !confirmedService} setBusy={setScheduling} /> : <div className="flex flex-wrap items-center gap-3">
                {!needsHistoryCheck(s.sendError?.error) && <ConfirmActionDialog
                    title={l('Подтвердите отправку', 'Confirm sending', 'Apstipriniet nosūtīšanu')}
                    description={l(
                        `Служебное уведомление «${typeLabel(type)}», каналы: ${channelLabel(s.channel, l)}. Писем ${letters}, карточек в кабинете ${s.preview?.app ?? 0}${s.attachments.length ? `, вложений ${s.attachments.length}` : ''}. Это действие нельзя отменить.`,
                        `Service notification «${typeLabel(type)}», channels: ${channelLabel(s.channel, l)}. ${letters} letters, ${s.preview?.app ?? 0} account cards${s.attachments.length ? `, ${s.attachments.length} attachments` : ''}. This cannot be undone.`,
                        `Servisa paziņojums «${typeLabel(type)}», kanāli: ${channelLabel(s.channel, l)}. ${letters} vēstules, ${s.preview?.app ?? 0} konta kartītes${s.attachments.length ? `, ${s.attachments.length} pielikumi` : ''}. Šo darbību nevar atsaukt.`
                    )}
                    confirmLabel={l('Отправить', 'Send', 'Nosūtīt')}
                    cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                    onConfirm={() => void send()}
                    trigger={
                        <Button disabled={!s.canSend || !confirmedService || locked}>
                            {s.sending
                                ? l('Отправка…', 'Sending…', 'Sūta…')
                                : l(`Отправить: писем ${letters}, в кабинет ${s.preview?.app ?? 0}`, `Send: ${letters} letters, ${s.preview?.app ?? 0} cards`, `Nosūtīt: ${letters} vēstules, ${s.preview?.app ?? 0} kartītes`)}
                        </Button>
                    }
                />}
                {!s.sendError && hint && <span className="text-xs text-muted-foreground">{mailErrorMessage(hint, l)}</span>}
            </div>}

            {s.sendError && <SendErrorNotice error={s.sendError} />}
            <AccountSendResultView state={s} />
        </div>
    );
}
