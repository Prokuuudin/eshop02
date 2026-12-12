'use client';

import type { ReactNode } from 'react';
import LocalizedLink from '@/components/LocalizedLink';
import { Button } from '@/components/ui/button';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { mailErrorMessage, type MailHint } from './editor/mail-editor-model';
import { MAILINGS_PATH } from './mailing-model';
import { needsHistoryCheck, sendOutcome } from './send-feedback-model';

export function MailingHistoryLink({ check = false }: { check?: boolean }): React.ReactElement {
    const { l } = useAdminLocale();
    return (
        <Button asChild size="sm" variant="outline">
            <LocalizedLink href={`${MAILINGS_PATH}/history`}>
                {check ? l('Проверить в истории', 'Check in history', 'Pārbaudīt vēsturē') : l('Открыть историю', 'Open history', 'Atvērt vēsturi')}
            </LocalizedLink>
        </Button>
    );
}

export function SendErrorNotice({ error }: { error: MailHint }): React.ReactElement {
    const { l } = useAdminLocale();
    const check = needsHistoryCheck(error.error);
    return (
        <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            <p>{check ? l(
                'Результат ещё нужно проверить. Часть сообщений могла уйти. Откройте историю и найдите эту рассылку. До проверки не отправляйте её снова.',
                'Check the outcome in history. Some messages may have gone out. Find this mailing there before sending anything again.',
                'Pārbaudiet rezultātu vēsturē. Daļa ziņu varēja tikt nosūtīta. Atrodiet izsūtni vēsturē, pirms kaut ko sūtāt atkārtoti.',
            ) : mailErrorMessage(error, l)}</p>
            {check && <MailingHistoryLink check />}
        </div>
    );
}

export function SendResultNotice({ accepted, cards = 0, failed, unknown, children }: {
    accepted: number; cards?: number; failed: number; unknown: number; children?: ReactNode;
}): React.ReactElement {
    const { l } = useAdminLocale();
    const outcome = sendOutcome(accepted, cards, failed, unknown);
    const messages = {
        complete: l('Отправка завершена. Итог по каналам доступен в истории.', 'Sending is complete. See the outcome by channel in history.', 'Sūtīšana pabeigta. Rezultātus pa kanāliem skatiet vēsturē.'),
        partial: l('Отправлено частично. В истории проверьте, какие сообщения не ушли.', 'Partly sent. Check in history which messages did not go out.', 'Nosūtīts daļēji. Vēsturē pārbaudiet, kuras ziņas netika nosūtītas.'),
        failed: l('Отправка не удалась. Проверьте подробности в истории, прежде чем исправлять рассылку.', 'Sending failed. Check the details in history before correcting the mailing.', 'Sūtīšana neizdevās. Pirms izsūtnes labošanas pārbaudiet detaļas vēsturē.'),
        unknown: l('Исход отправки не подтверждён для всех писем. Проверьте историю перед любым повтором.', 'Some email outcomes are unconfirmed. Check history before sending again.', 'Daļai vēstuļu iznākums nav apstiprināts. Pirms atkārtotas sūtīšanas pārbaudiet vēsturi.'),
        empty: l('Ни одно сообщение не отправлено. Проверьте исключения в истории.', 'No messages were sent. Check the exclusions in history.', 'Neviena ziņa netika nosūtīta. Pārbaudiet izņēmumus vēsturē.'),
    };
    return (
        <div role="status" className={`space-y-2 rounded-lg border px-4 py-3 text-sm ${outcome === 'complete' ? 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20' : 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20'}`}>
            <p className="font-medium">{messages[outcome]}</p>
            {accepted > 0 && <p>{l(`Писем принято почтовой службой — ${accepted}. Получение и прочтение не подтверждены.`, `Emails accepted by the mail service — ${accepted}. Receipt and reading are unconfirmed.`, `Pasta pakalpojums pieņēma vēstules — ${accepted}. Saņemšana un izlasīšana nav apstiprināta.`)}</p>}
            {cards > 0 && <p>{l(`Уведомлений размещено в личном кабинете — ${cards}.`, `Notifications posted to customer accounts — ${cards}.`, `Klientu kontos ievietoti paziņojumi — ${cards}.`)}</p>}
            {failed > 0 && <p>{l(`Писем не отправлено — ${failed}.`, `Emails not sent — ${failed}.`, `Vēstules netika nosūtītas — ${failed}.`)}</p>}
            {unknown > 0 && <p>{l(`Писем с неизвестным исходом — ${unknown}.`, `Emails with an unknown outcome — ${unknown}.`, `Vēstules ar nezināmu iznākumu — ${unknown}.`)}</p>}
            {children}
            <MailingHistoryLink check={outcome !== 'complete'} />
        </div>
    );
}
