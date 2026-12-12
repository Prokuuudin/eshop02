'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { isBroadcastBannerName } from '@/lib/broadcast-banner';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MailingsTabs } from '../MailingsTabs';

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
    attempts: { number: number; startedAt: string; finishedAt: string | null; outcome: string | null }[];
};
const emptyPage = { rows: [], next: null };
const fieldClass = 'min-w-0 rounded border bg-background px-2 py-1';

function label(status: string, l: Translate): string {
    switch (status) {
        case 'running': return l('Заявка в работе', 'Execution claimed', 'Izpildes pieprasījums aktīvs');
        case 'finished': return l('Завершено', 'Finished', 'Pabeigts');
        case 'interrupted': return l('Прервано', 'Interrupted', 'Pārtraukts');
        case 'recorded': return l('Записано в старом аудите', 'Recorded in old audit', 'Reģistrēts vecajā auditā');
        case 'unknown': return l('Нет подтверждения', 'Unconfirmed', 'Nav apstiprinājuma');
        case 'smtp_accepted': return l('Принято SMTP', 'Accepted by SMTP', 'SMTP pieņēma');
        case 'smtp_unknown': return l('Исход SMTP неизвестен', 'SMTP outcome unknown', 'SMTP iznākums nezināms');
        case 'app_created': return l('Создано в кабинете', 'Created in account', 'Izveidots kontā');
        case 'failed_confirmed': return l('Подтверждённая ошибка', 'Confirmed failure', 'Apstiprināta kļūda');
        case 'not_started': return l('Не начиналось', 'Not started', 'Nav sākts');
        case 'pending': return l('Ожидает', 'Pending', 'Gaida');
        case 'started': return l('Попытка начата', 'Attempt started', 'Mēģinājums sākts');
        case 'skipped': return l('Исключено', 'Excluded', 'Izslēgts');
        default: return '—';
    }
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

export function MailHistory({ canReadDeliveries, canAnonymize, legacyDraft }: {
    canReadDeliveries: boolean; canAnonymize: boolean; legacyDraft?: string;
}): React.ReactElement {
    const { l, locale, language } = useAdminLocale();
    const router = useRouter();
    const [archive, setArchive] = useState(false);
    const [filters, setFilters] = useState('');
    const [cursor, setCursor] = useState<string | null>(null);
    const [rows, setRows] = useState<Page<Row>>(emptyPage);
    const [selected, setSelected] = useState<string | null>(null);
    const [detail, setDetail] = useState<Detail | null>(null);
    const [deliveryCursor, setDeliveryCursor] = useState<string | null>(null);
    const [deliveries, setDeliveries] = useState<Page<Delivery>>(emptyPage);
    const [version, setVersion] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [mobile, setMobile] = useState(false);
    const [busy, setBusy] = useState(false);
    const [subjectMode, setSubjectMode] = useState(false);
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
        setSelected(id); setDetail(null); setDeliveries(emptyPage); setDeliveryCursor(null);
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
            mode: 'subject', ticket: values.get('ticket'), key: values.get('key'), subject: values.get('subject'),
        } : { mode: 'retention', ticket: values.get('ticket') };
        const data = await mutate(`${API}/${encodeURIComponent(detail.id)}/anonymize`, body);
        if (typeof data?.count === 'number' && typeof data.scope === 'string') setPending({ body, count: data.count, scope: data.scope, id: detail.id });
    }

    const totals = detail ? groupList(detail) : [];
    return (
        <main className="space-y-5 py-4">
            <h1 className="text-3xl font-bold">{l('История рассылок', 'Mailing history', 'Izsūtņu vēsture')}</h1>
            <MailingsTabs current="history" />
            {error && <p role="alert" className="text-destructive">{error === 'mail_send_execution_lock_held'
                ? l('Исполнитель ещё удерживает блокировку.', 'An executor still holds the lock.', 'Izpildītājs joprojām tur bloķējumu.')
                : l('Действие не выполнено.', 'The operation did not complete.', 'Darbība netika pabeigta.')}{' '}<code>{error}</code></p>}
            {notice && <p role="status">{notice}</p>}
            {legacyDraft && canAnonymize && (
                <form className="space-y-2 rounded border p-3" onSubmit={async event => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    if (await mutate(`/api/admin/mailings/drafts/${encodeURIComponent(legacyDraft)}/reconcile`, { verifiedStopped: form.get('verified') === 'on', ticket: form.get('ticket') })) {
                        setNotice(l('Исход отмечен неизвестным.', 'Outcome recorded as unknown.', 'Iznākums atzīmēts kā nezināms.'));
                    }
                }}>
                    <p className="font-medium">{l('Сверка старого черновика', 'Reconcile a legacy draft', 'Saskaņot agrāku melnrakstu')}</p>
                    <label className="block"><input type="checkbox" name="verified" required />{' '}{l('Завершение старого исполнителя проверено вне приложения', 'Legacy executor termination verified outside the application', 'Agrākā izpildītāja apturēšana pārbaudīta ārpus lietotnes')}</label>
                    <label>{l('Номер закрытой заявки', 'Internal ticket reference', 'Iekšējā pieteikuma numurs')}{' '}<input className={fieldClass} name="ticket" required maxLength={80} /></label>{' '}
                    <Button disabled={busy}>{l('Записать неизвестный исход', 'Record unknown outcome', 'Reģistrēt nezināmu iznākumu')}</Button>
                </form>
            )}
            <label className="block"><input type="checkbox" checked={archive} onChange={event => {
                setArchive(event.target.checked); setCursor(null); setFilters(''); setRows(emptyPage); open(null);
            }} />{' '}{l('Архив до этапа 5', 'Archive before stage 5', 'Arhīvs pirms 5. posma')}</label>
            {(
                <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
                    event.preventDefault();
                    const values = new FormData(event.currentTarget);
                    setFilters(new URLSearchParams(Array.from(values, ([key, value]) => [key, String(value)])).toString());
                    setCursor(null); open(null);
                }}>
                    <label>{l('Поиск', 'Search', 'Meklēt')}<input className={`block ${fieldClass}`} name="q" maxLength={100} /></label>
                    <label>{l('Автор', 'Author', 'Autors')}<input className={`block ${fieldClass}`} name="author" maxLength={100} /></label>
                    <label>{l('С даты', 'From date', 'No datuma')}<input className={`block ${fieldClass}`} name="from" type="date" /></label>
                    <label>{l('До даты', 'Before date', 'Pirms datuma')}<input className={`block ${fieldClass}`} name="to" type="date" /></label>
                    {!archive && <label>{l('Сценарий', 'Scenario', 'Scenārijs')}<select className={`block ${fieldClass}`} name="scenario">
                        <option value="">{l('Все', 'All', 'Visi')}</option>
                        <option value="marketing">{l('Рекламный', 'Marketing', 'Reklāmas')}</option>
                        <option value="notification">{l('Служебный', 'Service', 'Servisa')}</option>
                    </select></label>}
                    {!archive && <label>{l('Канал', 'Channel', 'Kanāls')}<select className={`block ${fieldClass}`} name="channel">
                        <option value="">{l('Все', 'All', 'Visi')}</option>
                        {['email', 'app'].map(value => <option key={value} value={value}>{channelName(value, l)}</option>)}
                    </select></label>}
                    {!archive && <label>{l('Статус', 'Status', 'Statuss')}<select className={`block ${fieldClass}`} name="status">
                        <option value="">{l('Все', 'All', 'Visi')}</option>
                        {['running', 'finished', 'interrupted'].map(value => <option key={value} value={value}>{label(value, l)}</option>)}
                    </select></label>}
                    <Button>{l('Применить', 'Apply', 'Lietot')}</Button>
                </form>
            )}
            {archive && <p>{l('Исторические записи неполны. Показаны сохранённые счётчики старого процесса.',
                'Historical records are incomplete. Only recorded counts from the previous process are shown.',
                'Arhīva ieraksti ir nepilnīgi. Rādīti tikai iepriekšējā procesa saglabātie skaitļi.')}</p>}
            {rows.rows.length === 0 && <p>{l('Записей нет.', 'No records.', 'Ierakstu nav.')}</p>}
            <ul className="divide-y rounded border">
                {rows.rows.map(row => (
                    <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 p-3">
                        <div>
                            <p>{row.name ?? '—'}{row.subject && row.subject !== row.name ? ` · ${row.subject}` : ''}</p>
                            <p className="text-sm text-muted-foreground">{dateTime(row.createdAt)} · {row.actorName ?? '—'} · {
                                row.scenario === 'marketing' || row.kind === 'broadcast' ? l('Рекламная', 'Marketing', 'Reklāmas')
                                    : row.scenario === 'notification' ? l('Служебная', 'Service', 'Servisa') : '—'
                            } · {(row.channels ?? (row.channel ? [row.channel] : [])).map(channel => channelName(channel, l)).join(', ') || '—'} · {label(row.status, l)}</p>
                            {archive && row.totals && <p className="text-sm">{Object.entries(row.totals).map(([key, value]) => `${key}: ${value}`).join(' · ') || l('Нет данных', 'No data', 'Datu nav')}</p>}
                            {!archive && <p className="text-sm">{groupList(row).map(group => `${channelName(group.channel, l)}: ${label(group.status, l)} ${group.count}`).join(' · ')}</p>}
                        </div>
                        {!archive && <Button variant="outline" type="button" onClick={() => open(row.id)}>{l('Детали', 'Details', 'Detaļas')}</Button>}
                    </li>
                ))}
            </ul>
            <div className="flex gap-2">
                {cursor && <Button variant="outline" onClick={() => setCursor(null)}>{l('Первая страница', 'First page', 'Pirmā lapa')}</Button>}
                {rows.next && <Button variant="outline" onClick={() => setCursor(rows.next)}>{l('Далее', 'Next', 'Tālāk')}</Button>}
            </div>
            {detail && detail.id === selected && (
                <section className="space-y-4 rounded border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-xl font-semibold">{detail.name} · {detail.subject}</h2>
                        <Button variant="outline" onClick={() => open(null)}>{l('Закрыть', 'Close', 'Aizvērt')}</Button>
                    </div>
                    <p>{detail.execution === 'active' ? l('Выполняется', 'Executing', 'Notiek izpilde')
                        : detail.execution === 'unconfirmed' ? l('Связь с исполнителем не подтверждена', 'Executor connection unconfirmed', 'Savienojums ar izpildītāju nav apstiprināts')
                            : label(detail.status, l)}</p>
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
                        {channelName(group.channel, l)} · {label(group.status, l)}: {group.count}{group.reason ? ` (${group.reason})` : ''}
                    </li>)}</ul>
                    {detail.snapshot?.content?.document?.preheader && <p>{detail.snapshot.content.document.preheader}</p>}
                    {detail.snapshot?.preview?.html && (
                        <div className="space-y-2">
                            <p>{l('Снимок письма с тестовой персонализацией', 'Letter snapshot with sample personalization', 'Vēstules momentuzņēmums ar testa personalizāciju')}</p>
                            <Button variant="outline" aria-pressed={!mobile} onClick={() => setMobile(false)}>{l('Компьютер', 'Desktop', 'Dators')}</Button>{' '}
                            <Button variant="outline" aria-pressed={mobile} onClick={() => setMobile(true)}>{l('Телефон', 'Mobile', 'Tālrunis')}</Button>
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
                    {canReadDeliveries && <div>
                        <h3 className="font-semibold">{l('Результаты по получателям', 'Recipient results', 'Saņēmēju rezultāti')}</h3>
                        {deliveries.individualDetailExpired && <p>{l('Срок хранения детализации истёк.', 'Recipient detail retention has expired.', 'Saņēmēju detalizācijas termiņš ir beidzies.')}</p>}
                        <ul>{deliveries.rows.map(row => <li key={row.id}>
                            {row.emailMask ?? row.accountId ?? '—'} · {channelName(row.channel, l)} · {label(row.status, l)}
                            {row.reason ? ` (${row.reason})` : ''}
                            {row.attempts.map(attempt => <span key={attempt.number}> · #{attempt.number} {dateTime(attempt.startedAt)}{attempt.outcome ? ` ${label(attempt.outcome, l)}` : ''}</span>)}
                        </li>)}</ul>
                        {deliveryCursor && <Button variant="outline" onClick={() => setDeliveryCursor(null)}>{l('Сначала', 'First', 'Sākums')}</Button>}
                        {deliveries.next && <Button variant="outline" onClick={() => setDeliveryCursor(deliveries.next)}>{l('Ещё получатели', 'More recipients', 'Vairāk saņēmēju')}</Button>}
                    </div>}
                    <div className="flex flex-wrap gap-2">
                        <Button disabled={busy} onClick={async () => {
                            const result = await mutate(`${API}/${encodeURIComponent(detail.id)}/draft`, {});
                            if (result?.id) router.push(`/${language}/admin/mailings?draft=${encodeURIComponent(result.id)}`);
                        }}>{l('Создать черновик', 'Create a draft', 'Izveidot melnrakstu')}</Button>
                        {detail.status === 'running' && <Button variant="outline" disabled={busy || detail.execution === 'active'} onClick={async () => {
                            if (!window.confirm(l('Сверить исполнение без повторной отправки?', 'Reconcile execution without sending again?', 'Saskaņot izpildi bez atkārtotas sūtīšanas?'))) return;
                            if (await mutate(`${API}/${encodeURIComponent(detail.id)}/reconcile`, {})) setVersion(v => v + 1);
                        }}>{l('Сверить исполнение', 'Reconcile execution', 'Saskaņot izpildi')}</Button>}
                    </div>
                    {canAnonymize && detail.status !== 'running' && (
                        <form className="space-y-2 rounded border p-3" onSubmit={beginAnonymization}>
                            <h3 className="font-semibold">{l('Ручное обезличивание', 'Manual anonymization', 'Manuāla anonimizācija')}</h3>
                            <label className="block"><input type="checkbox" checked={subjectMode} onChange={event => { setSubjectMode(event.target.checked); setPending(null); }} />{' '}{l('Подтверждённый запрос субъекта', 'Verified subject request', 'Pārbaudīts datu subjekta pieprasījums')}</label>
                            {subjectMode && <label className="flex flex-wrap items-center gap-2">
                                {l('Идентификатор', 'Identifier', 'Identifikators')}
                                <select className={fieldClass} name="key"><option value="accountId">{l('Аккаунт', 'Account', 'Konts')}</option><option value="subscriberId">{l('Подписка', 'Subscription', 'Abonements')}</option></select>
                                <input className={fieldClass} name="subject" required maxLength={72} />
                            </label>}
                            <label>{l('Номер закрытой заявки', 'Internal ticket reference', 'Iekšējā pieteikuma numurs')}{' '}<input className={fieldClass} name="ticket" required maxLength={80} /></label>{' '}
                            <Button variant="outline" disabled={busy}>{l('Проверить объём', 'Preview scope', 'Pārbaudīt apjomu')}</Button>
                            {pending?.id === detail.id && <p>{l('Записей к обезличиванию', 'Rows to anonymize', 'Anonimizējamie ieraksti')}: {pending.count}{' '}
                                <Button type="button" variant="destructive" disabled={busy || pending.count === 0} onClick={async () => {
                                    if (await mutate(`${API}/${encodeURIComponent(detail.id)}/anonymize`, { ...pending.body, expectedCount: pending.count, expectedScope: pending.scope })) {
                                        setPending(null); setDeliveryCursor(null); setVersion(v => v + 1);
                                        setNotice(l('Записи обезличены.', 'Rows anonymized.', 'Ieraksti anonimizēti.'));
                                    }
                                }}>{l('Подтвердить обезличивание', 'Confirm anonymization', 'Apstiprināt anonimizāciju')}</Button>
                            </p>}
                        </form>
                    )}
                </section>
            )}
        </main>
    );
}
