'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { isBroadcastBannerName } from '@/lib/broadcast-banner';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MailingsHelp } from '../MailingsHelp';
import { MailingsTabs } from '../MailingsTabs';
import { attemptLabelKey, historyOutcome } from './history-labels';

const API = '/api/admin/mailings/history';
type Translate = ReturnType<typeof useAdminLocale>['l'];
type Group = { channel: string; status: string; reason: string | null; count: number };
type Row = {
    id: string; createdAt: string; finishedAt?: string; actorName: string | null; name: string | null;
    subject?: string; status: string; scenario?: string; kind?: string; channel?: string; channels?: string[];
    totals?: { groups?: Group[]; planned?: { channel: string; planned: number; excluded: number }[]; response?: { excludedAtSelection?: number } } | Record<string, number>;
};
type Page<T> = { rows: T[]; next: string | null; individualDetailExpired?: boolean };
type Detail = Row & {
    execution?: 'active' | 'unconfirmed';
    assets?: { assetName: string; fileName: string; size: number }[];
    snapshot?: { preview?: { html: string; text: string }; content?: { card?: { title: string; message: string; link: string; image?: string }; document?: { preheader?: string } } };
};
type Delivery = {
    id: string; channel: string; status: string; reason: string | null; emailMask: string | null; accountId: string | null;
    attempts: { number: number; startedAt: string; finishedAt: string | null; outcome: string | null; errorCode?: string | null }[];
};
const emptyPage = { rows: [], next: null };
const ALL = 'all';
const fieldLabel = 'flex flex-col gap-1 text-sm';

function label(status: string, l: Translate): string {
    switch (status) {
        case 'running': return l('Заявка в работе', 'Execution claimed', 'Izpildes pieprasījums aktīvs');
        case 'finished': return l('Завершено', 'Finished', 'Pabeigts');
        case 'interrupted': return l('Прервано', 'Interrupted', 'Pārtraukts');
        case 'recorded': return l('Записано в старом аудите', 'Recorded in old audit', 'Reģistrēts vecajā auditā');
        case 'unknown': return l('Нет подтверждения', 'Unconfirmed', 'Nav apstiprinājuma');
        case 'smtp_accepted': return l('Принято почтовой службой', 'Accepted by the mail service', 'Pieņēma pasta pakalpojums');
        case 'smtp_unknown': return l('Исход отправки письма неизвестен', 'Email outcome unknown', 'Vēstules iznākums nav zināms');
        case 'app_created': return l('Размещено в личном кабинете', 'Posted to the customer account', 'Ievietots klienta kontā');
        case 'failed_confirmed': return l('Подтверждённая ошибка', 'Confirmed failure', 'Apstiprināta kļūda');
        case 'not_started': return l('Не начиналось', 'Not started', 'Nav sākts');
        case 'send_not_started': return l('Отправка не начиналась', 'Sending did not start', 'Sūtīšana netika sākta');
        case 'pending': return l('Ожидает', 'Pending', 'Gaida');
        case 'started': return l('Попытка начата', 'Attempt started', 'Mēģinājums sākts');
        case 'skipped': return l('Исключено', 'Excluded', 'Izslēgts');
        default: return '—';
    }
}

function reasonLabel(reason: string, l: Translate): string {
    switch (reason) {
        case 'suppressed': case 'opted_out': return l('отписка от рассылок', 'unsubscribed from mailings', 'atteicies no izsūtnēm');
        case 'no_consent': return l('нет согласия на рекламу', 'no marketing consent', 'nav piekrišanas reklāmai');
        case 'invitation_suppressed': return l('отказ от приглашений', 'declined invitations', 'atteicies no ielūgumiem');
        case 'not_eligible': return l('не подходит для отправки', 'not eligible', 'neatbilst nosūtīšanai');
        case 'shared_address': return l('общий адрес, письмо уже в плане', 'shared address, letter already planned', 'kopīga adrese, vēstule jau plānā');
        case 'channel_not_chosen': case 'channel': return l('канал не выбран', 'channel not chosen', 'kanāls nav izvēlēts');
        case 'notifications_off': return l('уведомления выключены', 'notifications off', 'paziņojumi izslēgti');
        case 'invalid_email': return l('неверный адрес', 'invalid address', 'nederīga adrese');
        default: return reason;
    }
}

const LEGACY_LABELS: Record<string, [string, string, string]> = {
    sent: ['отправлено', 'sent', 'nosūtīts'], failed: ['ошибок', 'failed', 'kļūdas'], skipped: ['пропущено', 'skipped', 'izlaists'],
    candidates: ['кандидатов', 'candidates', 'kandidāti'], recipients: ['получателей', 'recipients', 'saņēmēji'],
    notEligible: ['не подходят', 'not eligible', 'neatbilst'], optedOut: ['отписались', 'unsubscribed', 'atteikušies'],
    noConsent: ['без согласия', 'no consent', 'bez piekrišanas'], selected: ['выбрано', 'selected', 'atlasīti'],
    appDelivered: ['в кабинет', 'to accounts', 'uz kontiem'], emailsPlanned: ['писем в плане', 'emails planned', 'plānotās vēstules'],
    emailsSent: ['писем отправлено', 'emails sent', 'nosūtītās vēstules'], emailsFailed: ['писем с ошибкой', 'emails failed', 'neizdevušās vēstules'],
    ineligibleSkipped: ['пропущено неподходящих', 'ineligible skipped', 'izlaisti neatbilstošie'],
};

function errorText(code: string, l: Translate): string {
    switch (code) {
        case 'mail_send_execution_lock_held': return l('Отправка может продолжаться. Проверьте её статус позже.', 'Sending may still be in progress. Check the status again later.', 'Sūtīšana vēl var turpināties. Pārbaudiet statusu vēlāk.');
        case 'mail_send_already_finished': return l('Отправка уже завершена или сверена.', 'The send has already finished or been reconciled.', 'Sūtīšana jau pabeigta vai saskaņota.');
        case 'mail_send_scope_changed': return l('Объём изменился. Проверьте его заново.', 'The scope changed. Preview it again.', 'Apjoms mainījās. Pārbaudiet to vēlreiz.');
        case 'mail_send_retention_active': return l('Срок хранения детализации (180 дней) ещё не истёк.', 'The 180-day detail retention has not expired yet.', '180 dienu detalizācijas glabāšanas termiņš vēl nav beidzies.');
        case 'mail_send_not_finished': return l('Отправка ещё не завершена.', 'The send has not finished yet.', 'Sūtīšana vēl nav pabeigta.');
        case 'unsupported_snapshot': return l('Из этого снимка нельзя создать черновик.', 'A draft cannot be created from this snapshot.', 'No šī momentuzņēmuma nevar izveidot melnrakstu.');
        case 'draft_not_sending': return l('Черновик уже не в статусе «Отправляется».', 'The draft is no longer being sent.', 'Melnraksts vairs netiek sūtīts.');
        case 'use_mail_send_reconcile': return l('У черновика есть запись в истории: сверьте её там.', 'The draft has a history record: reconcile it there.', 'Melnrakstam ir vēstures ieraksts: saskaņojiet to tur.');
        case 'draft_conflict': return l('Черновик изменился. Обновите страницу.', 'The draft changed. Reload the page.', 'Melnraksts mainījās. Pārlādējiet lapu.');
        case 'invalid_body': return l('Проверьте заполненные поля.', 'Check the fields.', 'Pārbaudiet laukus.');
        case 'forbidden': return l('Недостаточно прав.', 'Not allowed.', 'Nav tiesību.');
        case 'not_found': return l('Запись не найдена.', 'Record not found.', 'Ieraksts nav atrasts.');
        case 'history_load_failed': return l('Не удалось загрузить историю.', 'Could not load the history.', 'Neizdevās ielādēt vēsturi.');
        default: return l('Действие не выполнено.', 'The operation did not complete.', 'Darbība netika pabeigta.');
    }
}

function title(row: Row): string {
    const name = row.name?.trim();
    if (!name) return row.subject || '—';
    return row.subject && row.subject !== name ? `${name} · ${row.subject}` : name;
}

/** The main result: accepted by SMTP unless only account notices went out, the other outcomes only when there are any. */
function outcomeText(groups: Group[], l: Translate): string {
    const outcome = historyOutcome(groups);
    return [
        outcome.accepted || !outcome.posted ? `${l('Принято SMTP', 'Accepted by SMTP', 'Pieņēma SMTP')}: ${outcome.accepted}` : '',
        outcome.posted ? `${l('В кабинет', 'To accounts', 'Uz kontiem')}: ${outcome.posted}` : '',
        outcome.failed ? `${l('Ошибки', 'Failed', 'Kļūdas')}: ${outcome.failed}` : '',
        outcome.unknown ? `${l('Результат неизвестен', 'Outcome unknown', 'Iznākums nav zināms')}: ${outcome.unknown}` : '',
        outcome.waiting ? `${l('Ожидают', 'Waiting', 'Gaida')}: ${outcome.waiting}` : '',
        outcome.skipped ? `${l('Исключено', 'Excluded', 'Izslēgti')}: ${outcome.skipped}` : '',
    ].filter(Boolean).join(' · ');
}

function groupList(row: Row): Group[] {
    return row.totals && 'groups' in row.totals && Array.isArray(row.totals.groups) ? row.totals.groups : [];
}

function channelName(channel: string, l: Translate): string {
    return channel === 'app' ? l('Кабинет', 'Account', 'Konts') : channel === 'both'
        ? l('Email и кабинет', 'Email and account', 'E-pasts un konts') : l('Email', 'Email', 'E-pasts');
}

async function requestJson<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(path, { cache: 'no-store', signal });
    if (!response.ok) throw new Error('history_load_failed');
    return response.json() as Promise<T>;
}

export function MailHistory({ canReadDeliveries, canAnonymize, legacyDraft, initialSend }: {
    canReadDeliveries: boolean; canAnonymize: boolean; legacyDraft?: string; initialSend?: string;
}): React.ReactElement {
    const { l, locale, language } = useAdminLocale();
    const router = useRouter();
    const [archive, setArchive] = useState(false);
    const [filters, setFilters] = useState('');
    const [cursor, setCursor] = useState<string | null>(null);
    const [rows, setRows] = useState<Page<Row>>(emptyPage);
    const [selected, setSelected] = useState<string | null>(initialSend ?? null);
    const [detail, setDetail] = useState<Detail | null>(null);
    const [deliveryCursor, setDeliveryCursor] = useState<string | null>(null);
    const [deliveries, setDeliveries] = useState<Page<Delivery>>(emptyPage);
    const [version, setVersion] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [mobile, setMobile] = useState(false);
    const [techOpen, setTechOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [subjectMode, setSubjectMode] = useState(false);
    const [subjectKey, setSubjectKey] = useState('accountId');
    const [legacyVerified, setLegacyVerified] = useState(false);
    const [scenario, setScenario] = useState(ALL);
    const [channel, setChannel] = useState(ALL);
    const [status, setStatus] = useState(ALL);
    const [pending, setPending] = useState<{ body: Record<string, unknown>; count: number; scope: string; id: string } | null>(null);
    const dateTime = (value: string) => new Date(value).toLocaleString(locale);

    useEffect(() => {
        const controller = new AbortController();
        const params = new URLSearchParams(filters);
        if (archive) params.set('archive', '1');
        if (cursor) params.set('cursor', cursor);
        requestJson<Page<Row>>(`${API}?${params}`, controller.signal).then(result => {
            if (!controller.signal.aborted) setRows(result);
        }).catch(() => { if (!controller.signal.aborted) setError('history_load_failed'); });
        return () => controller.abort();
    }, [archive, cursor, filters, version]);

    useEffect(() => {
        if (!selected) return;
        const controller = new AbortController();
        requestJson<Detail>(`${API}/${encodeURIComponent(selected)}`, controller.signal).then(result => {
            if (!controller.signal.aborted) setDetail(result);
        }).catch(() => { if (!controller.signal.aborted) setError('history_load_failed'); });
        return () => controller.abort();
    }, [selected, version]);

    useEffect(() => {
        if (!selected || !canReadDeliveries) return;
        const controller = new AbortController();
        requestJson<Page<Delivery>>(`${API}/${encodeURIComponent(selected)}/deliveries${deliveryCursor ? '?cursor=' + encodeURIComponent(deliveryCursor) : ''}`, controller.signal)
            .then(result => { if (!controller.signal.aborted) setDeliveries(result); })
            .catch(() => { if (!controller.signal.aborted) setError('history_load_failed'); });
        return () => controller.abort();
    }, [selected, canReadDeliveries, deliveryCursor, version]);

    function open(id: string | null) {
        setSelected(id); setDetail(null); setDeliveries(emptyPage); setDeliveryCursor(null); setTechOpen(false);
        setPending(null); setError(null); setNotice(null);
    }

    async function mutate(path: string, body: Record<string, unknown>): Promise<{ id?: string; count?: number; scope?: string } | null> {
        setBusy(true); setError(null); setNotice(null);
        try {
            const response = await fetch(path, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            const data = await response.json() as { error?: string; id?: string; count?: number; scope?: string };
            if (!response.ok) { setError(data.error ?? 'history_action_failed'); return null; }
            return data;
        } catch { setError('history_action_failed'); return null; }
        finally { setBusy(false); }
    }

    async function beginAnonymization(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!detail) return;
        const values = new FormData(event.currentTarget);
        const body = subjectMode ? {
            mode: 'subject', ticket: values.get('ticket'), key: subjectKey, subject: values.get('subject'),
        } : { mode: 'retention', ticket: values.get('ticket') };
        const data = await mutate(`${API}/${encodeURIComponent(detail.id)}/anonymize`, body);
        if (typeof data?.count === 'number' && typeof data.scope === 'string') setPending({ body, count: data.count, scope: data.scope, id: detail.id });
    }

    const totals = detail ? groupList(detail) : [];
    const filterSelect = (value: string, set: (value: string) => void, title: string, options: [string, string][]) => (
        <label className={fieldLabel}>{title}
            <Select value={value} onValueChange={set}>
                <SelectTrigger className="w-40" aria-label={title}><SelectValue /></SelectTrigger>
                <SelectContent>
                    <SelectItem value={ALL}>{l('Все', 'All', 'Visi')}</SelectItem>
                    {options.map(([option, text]) => <SelectItem key={option} value={option}>{text}</SelectItem>)}
                </SelectContent>
            </Select>
        </label>
    );
    return (
        <main className="mailing-history w-full space-y-6 py-4 text-foreground">
            <div>
                <h1 className="text-3xl font-bold">{l('Рассылки', 'Mailings', 'Izsūtnes')}</h1>
                <MailingsTabs current="history" />
                <MailingsHelp />
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{errorText(error, l)}</p>}
            {notice && <p role="status" className="text-sm text-green-700 dark:text-green-400">{notice}</p>}
            {legacyDraft && canAnonymize && (
                <form className="mailing-history__legacy space-y-3 rounded-lg border border-border bg-card p-4" onSubmit={async event => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    if (await mutate(`/api/admin/mailings/drafts/${encodeURIComponent(legacyDraft)}/reconcile`, { verifiedStopped: legacyVerified, ticket: form.get('ticket') })) {
                        setNotice(l('Исход отмечен неизвестным.', 'Outcome recorded as unknown.', 'Iznākums atzīmēts kā nezināms.'));
                    }
                }}>
                    <h2 className="font-semibold">{l('Сверка старого черновика', 'Reconcile a legacy draft', 'Saskaņot agrāku melnrakstu')}</h2>
                    <p className="text-sm text-muted-foreground">{l(
                        'Отправка этого черновика началась до журнала. Повторной отправки не будет: исход будет записан как неизвестный.',
                        'This draft started sending before the journal. Nothing is sent again: the outcome is recorded as unknown.',
                        'Šī melnraksta sūtīšana sākās pirms žurnāla. Nekas netiks sūtīts atkārtoti: iznākums tiks reģistrēts kā nezināms.')}</p>
                    <Checkbox checked={legacyVerified} onCheckedChange={setLegacyVerified}
                        label={l('Завершение старого исполнителя проверено вне приложения', 'Legacy executor termination verified outside the application', 'Agrākā izpildītāja apturēšana pārbaudīta ārpus lietotnes')} />
                    <div className="flex flex-wrap items-end gap-3">
                        <label className={fieldLabel}>{l('Номер закрытой заявки', 'Internal ticket reference', 'Iekšējā pieteikuma numurs')}
                            <Input className="w-56" name="ticket" required maxLength={80} /></label>
                        <Button disabled={busy || !legacyVerified}>{l('Записать неизвестный исход', 'Record unknown outcome', 'Reģistrēt nezināmu iznākumu')}</Button>
                    </div>
                </form>
            )}
            <Checkbox checked={archive} onCheckedChange={checked => {
                setArchive(checked); setCursor(null); setFilters(''); setRows(emptyPage); open(null);
            }} label={l('Архив до этапа 5', 'Archive before stage 5', 'Arhīvs pirms 5. posma')} />
            <form className="mailing-history__filters flex flex-wrap items-end gap-3" onSubmit={event => {
                event.preventDefault();
                const values = new FormData(event.currentTarget);
                const params = new URLSearchParams();
                for (const [key, value] of values) if (String(value).trim()) params.set(key, String(value).trim());
                if (!archive) for (const [key, value] of [['scenario', scenario], ['channel', channel], ['status', status]]) if (value !== ALL) params.set(key, value);
                setFilters(params.toString());
                setCursor(null); open(null);
            }}>
                <label className={fieldLabel}>{l('Поиск', 'Search', 'Meklēt')}<Input className="w-48" name="q" maxLength={100} /></label>
                <label className={fieldLabel}>{l('Автор', 'Author', 'Autors')}<Input className="w-40" name="author" maxLength={100} /></label>
                <label className={fieldLabel}>{l('С даты', 'From date', 'No datuma')}<Input className="w-40" name="from" type="date" /></label>
                <label className={fieldLabel}>{l('До даты', 'Before date', 'Pirms datuma')}<Input className="w-40" name="to" type="date" /></label>
                {!archive && filterSelect(scenario, setScenario, l('Сценарий', 'Scenario', 'Scenārijs'), [
                    ['marketing', l('Рекламный', 'Marketing', 'Reklāmas')], ['notification', l('Служебный', 'Service', 'Servisa')]])}
                {!archive && filterSelect(channel, setChannel, l('Канал', 'Channel', 'Kanāls'),
                    ['email', 'app'].map(value => [value, channelName(value, l)]))}
                {!archive && filterSelect(status, setStatus, l('Статус', 'Status', 'Statuss'),
                    ['running', 'finished', 'interrupted'].map(value => [value, label(value, l)]))}
                <Button>{l('Применить', 'Apply', 'Lietot')}</Button>
            </form>
            {archive && <p className="text-sm text-muted-foreground">{l('Исторические записи неполны. Показаны сохранённые счётчики старого процесса.',
                'Historical records are incomplete. Only recorded counts from the previous process are shown.',
                'Arhīva ieraksti ir nepilnīgi. Rādīti tikai iepriekšējā procesa saglabātie skaitļi.')}</p>}
            {rows.rows.length === 0 && <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{l('Записей нет.', 'No records.', 'Ierakstu nav.')}</p>}
            {rows.rows.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                {rows.rows.map(row => (
                    <li key={row.id} className="mailing-history__item flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1 space-y-1">
                            <p className="font-medium">{title(row)}</p>
                            <p className="text-xs text-muted-foreground">{dateTime(row.createdAt)} · {row.actorName ?? '—'} · {
                                row.scenario === 'marketing' || row.kind === 'broadcast' ? l('Рекламная', 'Marketing', 'Reklāmas')
                                    : row.scenario === 'notification' ? l('Служебная', 'Service', 'Servisa') : '—'
                            } · {(row.channels ?? (row.channel ? [row.channel] : [])).map(channel => channelName(channel, l)).join(', ') || '—'} · {label(row.status, l)}</p>
                            {archive && row.totals && <p className="text-sm">{Object.entries(row.totals).map(([key, value]) => {
                                const names = LEGACY_LABELS[key];
                                return `${names ? l(...names) : key}: ${value}`;
                            }).join(' · ') || l('Нет данных', 'No data', 'Datu nav')}</p>}
                            {!archive && groupList(row).length > 0 && <p className="text-sm">{outcomeText(groupList(row), l)}</p>}
                        </div>
                        {!archive && <Button size="sm" variant="outline" type="button" onClick={() => open(row.id)}>{l('Открыть', 'Open', 'Atvērt')}</Button>}
                    </li>
                ))}
            </ul>}
            <div className="flex gap-2">
                {cursor && <Button variant="outline" onClick={() => setCursor(null)}>{l('Первая страница', 'First page', 'Pirmā lapa')}</Button>}
                {rows.next && <Button variant="outline" onClick={() => setCursor(rows.next)}>{l('Далее', 'Next', 'Tālāk')}</Button>}
            </div>
            {detail && detail.id === selected && (
                <section className="mailing-history__detail space-y-4 rounded-lg border border-border bg-card p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-xl font-semibold">{title(detail)}</h2>
                        <Button size="sm" variant="outline" onClick={() => open(null)}>{l('Закрыть', 'Close', 'Aizvērt')}</Button>
                    </div>
                    <p>{detail.execution === 'active' ? l('Выполняется', 'Executing', 'Notiek izpilde')
                        : detail.execution === 'unconfirmed' ? l('Завершение отправки не подтверждено', 'Sending has not been confirmed complete', 'Sūtīšanas pabeigšana nav apstiprināta')
                            : label(detail.status, l)}</p>
                    {totals.length > 0 && <p className="text-base font-medium">{outcomeText(totals, l)}</p>}
                    {detail.snapshot?.content?.document?.preheader && <p>{detail.snapshot.content.document.preheader}</p>}
                    {detail.snapshot?.preview?.html && (
                        <div className="space-y-2">
                            <p>{l('Снимок письма с тестовой персонализацией', 'Letter snapshot with sample personalization', 'Vēstules momentuzņēmums ar testa personalizāciju')}</p>
                            <div className="flex gap-2">
                                <Button size="sm" variant={mobile ? 'outline' : 'default'} aria-pressed={!mobile} onClick={() => setMobile(false)}>{l('Компьютер', 'Desktop', 'Dators')}</Button>
                                <Button size="sm" variant={mobile ? 'default' : 'outline'} aria-pressed={mobile} onClick={() => setMobile(true)}>{l('Телефон', 'Mobile', 'Tālrunis')}</Button>
                            </div>
                            <iframe tabIndex={-1} sandbox="" title={l('Снимок письма', 'Letter snapshot', 'Vēstules momentuzņēmums')}
                                className={`pointer-events-none mx-auto h-96 w-full rounded border bg-white ${mobile ? 'max-w-[360px]' : 'max-w-[600px]'}`}
                                srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; style-src 'unsafe-inline'">${detail.snapshot.preview.html}`} />
                            <details><summary>{l('Текст письма', 'Plain text', 'Vēstules teksts')}</summary><p className="whitespace-pre-wrap">{detail.snapshot.preview.text}</p></details>
                        </div>
                    )}
                    {detail.snapshot?.content?.card?.title && <div className="rounded border p-3">
                        <h3 className="font-semibold">{l('Карточка кабинета', 'Account card', 'Konta kartīte')}</h3>
                        <p>{detail.snapshot.content.card.title}</p><p className="whitespace-pre-wrap">{detail.snapshot.content.card.message}</p>
                        {detail.snapshot.content.card.image && isBroadcastBannerName(detail.snapshot.content.card.image) &&
                            <Image src={`/api/media/${detail.snapshot.content.card.image}`} alt="" width={640} height={320} unoptimized className="h-auto max-w-full" />}
                        {detail.snapshot.content.card.link && <p>{detail.snapshot.content.card.link}</p>}
                    </div>}
                    {canReadDeliveries && !!detail.assets?.length && <ul>
                        {detail.assets.map(asset => <li key={asset.assetName}><a className="underline" download
                            href={`${API}/${encodeURIComponent(detail.id)}/asset?name=${encodeURIComponent(asset.assetName)}`}>{asset.fileName}</a></li>)}
                    </ul>}
                    <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={busy} onClick={async () => {
                            const result = await mutate(`${API}/${encodeURIComponent(detail.id)}/draft`, {});
                            if (result?.id) router.push(`/${language}/admin/mailings?draft=${encodeURIComponent(result.id)}&copied=1`);
                        }}>{l('Создать черновик', 'Create a draft', 'Izveidot melnrakstu')}</Button>
                        {detail.status === 'running' && <ConfirmActionDialog
                            title={l('Сверить прерванную отправку?', 'Reconcile the interrupted send?', 'Saskaņot pārtraukto sūtīšanu?')}
                            description={l(
                                'Сверяйте результат только после того, как ответственный администратор подтвердит остановку отправки. Сверка уточняет статусы. Письма, которые могли уйти, получат отметку «Исход отправки письма неизвестен».',
                                'Reconcile only after the administrator responsible for mailings confirms that sending has stopped. Reconciliation updates statuses. Emails that may have gone out will be marked «Email outcome unknown».',
                                'Saskaņojiet rezultātu tikai pēc tam, kad atbildīgais administrators apstiprina, ka sūtīšana ir apstājusies. Saskaņošana precizē statusus. Vēstules, kuras varēja tikt nosūtītas, atzīmēs kā «Vēstules iznākums nav zināms».')}
                            confirmLabel={l('Сверить', 'Reconcile', 'Saskaņot')} cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                            onConfirm={() => void mutate(`${API}/${encodeURIComponent(detail.id)}/reconcile`, {}).then(result => { if (result) setVersion(v => v + 1); })}
                            trigger={<Button variant="outline" disabled={busy || detail.execution === 'active'}>{l('Сверить исполнение', 'Reconcile execution', 'Saskaņot izpildi')}</Button>} />}
                    </div>
                    <Button type="button" size="sm" variant="ghost" aria-expanded={techOpen} onClick={() => setTechOpen(open => !open)}>
                        {techOpen ? l('Скрыть подробности', 'Hide details', 'Slēpt detaļas') : l('Подробнее', 'More details', 'Sīkāk')}
                    </Button>
                    {techOpen && <div className="mailing-history__technical space-y-4 border-t border-border pt-4 text-sm">
                    {detail.totals && 'planned' in detail.totals && Array.isArray(detail.totals.planned) && (
                        <ul>{detail.totals.planned.map(row => {
                            const processed = totals.filter(group => group.channel === row.channel
                                && ['smtp_accepted', 'smtp_unknown', 'app_created', 'failed_confirmed'].includes(group.status))
                                .reduce((sum, group) => sum + group.count, 0);
                            return <li key={row.channel}>{channelName(row.channel, l)} · {l('Запланировано / исключено при подборе / обработано',
                                'Planned / excluded at selection / processed', 'Plānots / atlasē izslēgts / apstrādāts')}: {row.planned} / {row.excluded} / {processed}</li>;
                        })}</ul>
                    )}
                    {detail.totals && 'response' in detail.totals && typeof detail.totals.response === 'object'
                        && typeof detail.totals.response?.excludedAtSelection === 'number' && <p>{
                            l('Исключено при подборе всей аудитории', 'Excluded during full audience selection', 'Izslēgti visas auditorijas atlasē')
                        }: {detail.totals.response.excludedAtSelection}</p>}
                    <ul>{totals.map(group => <li key={`${group.channel}-${group.status}-${group.reason}`}>
                        {channelName(group.channel, l)} · {label(group.status, l)}: {group.count}{group.reason ? ` (${reasonLabel(group.reason, l)})` : ''}
                    </li>)}</ul>
                    {totals.some(group => group.status === 'smtp_accepted') && <p className="text-sm text-muted-foreground">{l(
                        'Почтовая служба приняла письма. Получение и прочтение не подтверждены.',
                        'The mail service accepted the emails. Receipt and reading are unconfirmed.',
                        'Pasta pakalpojums pieņēma vēstules. Saņemšana un izlasīšana nav apstiprināta.',
                    )}</p>}
                    {canReadDeliveries && <div>
                        <h3 className="font-semibold">{l('Результаты по получателям', 'Recipient results', 'Saņēmēju rezultāti')}</h3>
                        {deliveries.individualDetailExpired && <p>{l('Срок хранения детализации истёк.', 'Recipient detail retention has expired.', 'Saņēmēju detalizācijas termiņš ir beidzies.')}</p>}
                        <ul>{deliveries.rows.map(row => <li key={row.id}>
                            {row.emailMask ?? row.accountId ?? '—'} · {channelName(row.channel, l)} · {label(row.status, l)}
                            {row.reason ? ` (${reasonLabel(row.reason, l)})` : ''}
                            {row.attempts.map(attempt => <span key={attempt.number}> · #{attempt.number} {dateTime(attempt.startedAt)}{attemptLabelKey(attempt) ? ` ${label(attemptLabelKey(attempt) as string, l)}` : ''}</span>)}
                        </li>)}</ul>
                        {deliveryCursor && <Button variant="outline" onClick={() => setDeliveryCursor(null)}>{l('Сначала', 'First', 'Sākums')}</Button>}
                        {deliveries.next && <Button variant="outline" onClick={() => setDeliveryCursor(deliveries.next)}>{l('Ещё получатели', 'More recipients', 'Vairāk saņēmēju')}</Button>}
                    </div>}
                    {canAnonymize && detail.status !== 'running' && (
                        <form className="mailing-history__anonymize space-y-3 rounded-lg border border-border p-4" onSubmit={beginAnonymization}>
                            <h3 className="font-semibold">{l('Ручное обезличивание', 'Manual anonymization', 'Manuāla anonimizācija')}</h3>
                            <Checkbox checked={subjectMode} onCheckedChange={checked => { setSubjectMode(checked); setPending(null); }}
                                label={l('Подтверждённый запрос субъекта', 'Verified subject request', 'Pārbaudīts datu subjekta pieprasījums')} />
                            <div className="flex flex-wrap items-end gap-3">
                                {subjectMode && <label className={fieldLabel}>{l('Идентификатор', 'Identifier', 'Identifikators')}
                                    <Select value={subjectKey} onValueChange={value => { setSubjectKey(value); setPending(null); }}>
                                        <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="accountId">{l('Аккаунт', 'Account', 'Konts')}</SelectItem>
                                            <SelectItem value="subscriberId">{l('Подписка', 'Subscription', 'Abonements')}</SelectItem>
                                        </SelectContent>
                                    </Select></label>}
                                {subjectMode && <label className={fieldLabel}>{l('Значение ID', 'ID value', 'ID vērtība')}<Input className="w-56" name="subject" required maxLength={72} /></label>}
                                <label className={fieldLabel}>{l('Номер закрытой заявки', 'Internal ticket reference', 'Iekšējā pieteikuma numurs')}
                                    <Input className="w-56" name="ticket" required maxLength={80} /></label>
                                <Button variant="outline" disabled={busy}>{l('Проверить объём', 'Preview scope', 'Pārbaudīt apjomu')}</Button>
                            </div>
                            {pending?.id === detail.id && <div className="flex flex-wrap items-center gap-3 text-sm">
                                <span>{l('Записей к обезличиванию', 'Rows to anonymize', 'Anonimizējamie ieraksti')}: {pending.count}</span>
                                <ConfirmActionDialog
                                    title={l('Обезличить записи?', 'Anonymize the rows?', 'Anonimizēt ierakstus?')}
                                    description={l(
                                        `Будут удалены маски адресов и связи с аккаунтами в ${pending.count} записях. Агрегаты, снимок и защита от повтора сохранятся. Отменить нельзя.`,
                                        `Address masks and account links are removed from ${pending.count} rows. Totals, the snapshot and replay protection stay. This cannot be undone.`,
                                        `No ${pending.count} ierakstiem tiks noņemtas adrešu maskas un saites ar kontiem. Kopsummas, momentuzņēmums un aizsardzība pret atkārtojumu saglabāsies. To nevar atsaukt.`)}
                                    confirmLabel={l('Обезличить', 'Anonymize', 'Anonimizēt')} cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                                    onConfirm={() => void mutate(`${API}/${encodeURIComponent(detail.id)}/anonymize`, { ...pending.body, expectedCount: pending.count, expectedScope: pending.scope }).then(result => {
                                        if (!result) return;
                                        setPending(null); setDeliveryCursor(null); setVersion(v => v + 1);
                                        setNotice(l('Записи обезличены.', 'Rows anonymized.', 'Ieraksti anonimizēti.'));
                                    })}
                                    trigger={<Button type="button" variant="destructive" disabled={busy || pending.count === 0}>{l('Подтвердить обезличивание', 'Confirm anonymization', 'Apstiprināt anonimizāciju')}</Button>} />
                            </div>}
                        </form>
                    )}
                    </div>}
                </section>
            )}
        </main>
    );
}
