'use client';

import { useState } from 'react';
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
import { useUnsavedChangesWarning } from './editor/useUnsavedChangesWarning';
import { useAccountSend } from './useAccountSend';
import { AccountChannelField, AccountRecipientPicker, channelLabel } from './AccountRecipientPicker';
import { AccountCardFields, AccountSendResultView, AttachmentsField } from './AccountCardFields';

const ID = 'mailing-service';

/**
 * «Служебное уведомление»: clients with an account, by their notification settings
 * (/api/admin/notifications/send with info/success/warning). Not for advertising: promo goes
 * through «Рекламная рассылка», which needs a marketing basis for every recipient.
 */
export function ServiceNotificationComposer({ start }: { start: { type: ServiceNotificationType; filter: ServiceFilter } }): React.ReactElement {
    const { l } = useAdminLocale();
    const [type, setType] = useState<ServiceNotificationType>(start.type);
    // The administrator confirms each send is a service message (not a control: a reminder of the rule).
    const [confirmedService, setConfirmedService] = useState(false);
    const draft = useMailDraft();
    const s = useAccountSend({ type, draft, initialFilter: start.filter, active: true });
    useUnsavedChangesWarning((draft.dirty || s.dirty) && !s.sending, l(
        'Уведомление не отправлено. Уйти со страницы и потерять его содержимое?',
        'The notification has not been sent. Leave the page and lose its content?',
        'Paziņojums nav nosūtīts. Pamest lapu un zaudēt tā saturu?'
    ));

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
                        <Select value={type} disabled={s.sending} onValueChange={(v) => setType(v as ServiceNotificationType)}>
                            <SelectTrigger id={`${ID}-type`} className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                {SERVICE_TYPES.map((value) => <SelectItem key={value} value={value}>{typeLabel(value)}</SelectItem>)}
                            </SelectContent>
                        </Select>
                        <p className="text-xs text-muted-foreground">{l('Определяет цвет письма и значок карточки.', 'Sets the letter colour and the card icon.', 'Nosaka vēstules krāsu un kartītes ikonu.')}</p>
                    </div>
                    <AccountChannelField state={s} idPrefix={ID} disabled={s.sending} hint={l(
                        'Клиент получит уведомление только по каналам из своих настроек уведомлений; выбор канала только сужает доставку.',
                        'A client gets the notification only through channels in their notification settings; the channel choice only narrows delivery.',
                        'Klients saņem paziņojumu tikai pa kanāliem no saviem paziņojumu iestatījumiem; kanāla izvēle tikai sašaurina piegādi.'
                    )} />
                </div>
                <AccountRecipientPicker state={s} filters={SERVICE_FILTERS} idPrefix={ID} disabled={s.sending} />
            </section>

            {s.sendsEmail ? (
                <MailContentFields draft={draft} idPrefix={ID} disabled={s.sending} errorBlock={errorBlock} accent={NOTIFICATION_ACCENT[type]} unsubscribe={false} />
            ) : (
                <p className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                    {l('Выбран канал «Только личный кабинет»: письмо не отправляется.', 'The channel is «Account only»: no letter is sent.', 'Izvēlēts kanāls «Tikai konts»: vēstule netiek sūtīta.')}
                </p>
            )}
            {s.createsCard && <AccountCardFields state={s} draft={draft} idPrefix={ID} disabled={s.sending} />}
            <AttachmentsField state={s} disabled={s.sending} />

            <label htmlFor={`${ID}-confirm`} className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox id={`${ID}-confirm`} checked={confirmedService} disabled={s.sending} onCheckedChange={(v) => setConfirmedService(v === true)} className="mt-0.5" />
                <span>{l('Это служебное сообщение, а не реклама', 'This is a service message, not advertising', 'Šī ir servisa ziņa, nevis reklāma')}</span>
            </label>

            <div className="flex flex-wrap items-center gap-3">
                <ConfirmActionDialog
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
                        <Button disabled={!s.canSend || !confirmedService}>
                            {s.sending
                                ? l('Отправка…', 'Sending…', 'Sūta…')
                                : l(`Отправить: писем ${letters}, в кабинет ${s.preview?.app ?? 0}`, `Send: ${letters} letters, ${s.preview?.app ?? 0} cards`, `Nosūtīt: ${letters} vēstules, ${s.preview?.app ?? 0} kartītes`)}
                        </Button>
                    }
                />
                {!s.sendError && hint && <span className="text-xs text-muted-foreground">{mailErrorMessage(hint, l)}</span>}
            </div>

            {s.sendError && (
                <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
                    {mailErrorMessage(s.sendError, l)}
                </div>
            )}
            <AccountSendResultView state={s} />
        </div>
    );
}
