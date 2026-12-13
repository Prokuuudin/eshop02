'use client';

import { useCallback, useEffect, useState } from 'react';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { MailingsHelp } from '../MailingsHelp';
import { MailingsTabs } from '../MailingsTabs';

type Row = { id: string; operatorId: string; operatorName: string; address: string; label: string; createdAt: string; disabledAt: string | null };
type Operator = { id: string; name: string };

/**
 * Allowlist of test letter addresses (stage 5c). Each address is approved for one operator, as
 * that operator's own or a dedicated test mailbox under their control. Removing disables the
 * entry; the journal of past tests stays. Every change is audited on the server.
 */
export function TestAddressManager(): React.ReactElement {
    const { l, locale } = useAdminLocale();
    const [rows, setRows] = useState<Row[] | null>(null);
    const [operators, setOperators] = useState<Operator[]>([]);
    const [operatorId, setOperatorId] = useState('');
    const [address, setAddress] = useState('');
    const [label, setLabel] = useState('');
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

    const errorText = useCallback((error: string, max = 10) => {
        switch (error) {
            case 'invalid_address': return l('Введите один точный email-адрес.', 'Enter one exact email address.', 'Ievadiet vienu precīzu e-pasta adresi.');
            case 'invalid_label': return l('Укажите метку (почтовый клиент), до 60 символов.', 'Enter a label (mail client), up to 60 characters.', 'Norādiet iezīmi (pasta klients), līdz 60 rakstzīmēm.');
            case 'invalid_operator': return l('Выберите администратора, который будет отправлять тест.', 'Choose the administrator who will send the test.', 'Izvēlieties administratoru, kurš sūtīs testa vēstuli.');
            case 'already_allowed': return l('Этот адрес уже разрешён этому оператору.', 'This address is already allowed for this operator.', 'Šī adrese šim operatoram jau ir atļauta.');
            case 'too_many': return l(`У оператора уже ${max} адресов.`, `The operator already has ${max} addresses.`, `Operatoram jau ir ${max} adreses.`);
            case 'not_found': return l('Запись уже отключена или не найдена.', 'The entry is already disabled or not found.', 'Ieraksts jau ir atspējots vai nav atrasts.');
            case 'forbidden': return l('Списком управляет администратор с доступом к рассылкам и пользователям.', 'An administrator with access to mailings and users manages this list.', 'Sarakstu pārvalda administrators ar piekļuvi izsūtnēm un lietotājiem.');
            default: return l('Не удалось выполнить действие. Повторите.', 'The action failed. Try again.', 'Darbību neizdevās izpildīt. Mēģiniet vēlreiz.');
        }
    }, [l]);

    const [version, setVersion] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        fetch('/api/admin/mailings/test-addresses', { signal: controller.signal }).then(async (res) => {
            const data = res.ok ? await res.json() as { addresses?: Row[]; operators?: Operator[] } : null;
            if (controller.signal.aborted) return;
            if (!data) {
                setRows([]);
                setNotice({ ok: false, text: errorText(res.status === 403 ? 'forbidden' : 'internal_error') });
                return;
            }
            setRows(data.addresses ?? []);
            setOperators(data.operators ?? []);
        }).catch(() => {
            if (controller.signal.aborted) return;
            setRows([]);
            setNotice({ ok: false, text: errorText('internal_error') });
        });
        return () => controller.abort();
    }, [errorText, version]);

    const mutate = async (url: string, init: RequestInit, success: string) => {
        setBusy(true);
        setNotice(null);
        try {
            const res = await fetch(url, init);
            const data = await res.json().catch(() => ({})) as { error?: unknown; max?: unknown };
            if (!res.ok) {
                setNotice({ ok: false, text: errorText(typeof data.error === 'string' ? data.error : 'internal_error', typeof data.max === 'number' ? data.max : undefined) });
                return false;
            }
            setNotice({ ok: true, text: success });
            setVersion((value) => value + 1);
            return true;
        } catch {
            setNotice({ ok: false, text: errorText('internal_error') });
            return false;
        } finally {
            setBusy(false);
        }
    };
    const add = async (event: React.FormEvent) => {
        event.preventDefault();
        const done = await mutate('/api/admin/mailings/test-addresses', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operatorId, address, label }),
        }, l('Адрес разрешён.', 'The address is allowed.', 'Adrese ir atļauta.'));
        if (done) { setAddress(''); setLabel(''); }
    };
    const date = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });

    return (
        <main className="mailing-test-addresses w-full space-y-6 py-4 text-foreground">
            <div>
                <h1 className="text-3xl font-bold">{l('Рассылки', 'Mailings', 'Izsūtnes')}</h1>
                <MailingsTabs current="test-addresses" />
                <MailingsHelp />
            </div>
            <section className="space-y-2">
                <h2 className="text-xl font-semibold">{l('Тестовые адреса', 'Test addresses', 'Testa adreses')}</h2>
                <p className="text-sm text-muted-foreground">
                    {l(
                        'Согласуйте адрес с владельцем магазина. Назначьте администратору, который будет отправлять тест, точный адрес его ящика или тестового ящика под его контролем. Он сможет выбрать этот адрес в окне тестовой отправки.',
                        'Confirm the address with the shop owner. Assign the administrator sending the test the exact address of their own mailbox or a test mailbox they control. They can then select it in the test dialog.',
                        'Saskaņojiet adresi ar veikala īpašnieku. Piešķiriet administratoram, kurš sūtīs testu, precīzu viņa pastkastītes vai viņa pārvaldītas testa pastkastītes adresi. Viņš varēs to izvēlēties testa sūtīšanas logā.'
                    )}
                </p>
            </section>
            <form className="mailing-test-addresses__form grid gap-3 rounded-lg border border-border bg-card p-4 md:grid-cols-4 md:items-end" onSubmit={(event) => void add(event)}>
                <label className="grid gap-1 text-sm">{l('Кто отправляет тест', 'Who sends the test', 'Kas sūta testa vēstuli')}
                    <Select value={operatorId} onValueChange={setOperatorId}>
                        <SelectTrigger><SelectValue placeholder={l('Выберите', 'Choose', 'Izvēlieties')} /></SelectTrigger>
                        <SelectContent>
                            {operators.map((op) => <SelectItem key={op.id} value={op.id}>{op.name}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </label>
                <label className="grid gap-1 text-sm">{l('Email-адрес', 'Email address', 'E-pasta adrese')}
                    <Input type="email" value={address} maxLength={254} autoComplete="off" onChange={(e) => setAddress(e.target.value)} />
                </label>
                <label className="grid gap-1 text-sm">{l('Метка (почтовый клиент)', 'Label (mail client)', 'Iezīme (pasta klients)')}
                    <Input value={label} maxLength={60} placeholder="Gmail / Outlook" onChange={(e) => setLabel(e.target.value)} />
                </label>
                <Button type="submit" disabled={busy || !operatorId || !address.trim() || !label.trim()}>{l('Разрешить адрес', 'Allow the address', 'Atļaut adresi')}</Button>
            </form>
            {notice && <p role={notice.ok ? 'status' : 'alert'} className={`text-sm ${notice.ok ? 'text-green-700 dark:text-green-400' : 'text-destructive'}`}>{notice.text}</p>}
            {rows === null ? (
                <p className="text-sm text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>
            ) : rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{l('Список пуст.', 'The list is empty.', 'Saraksts ir tukšs.')}</p>
            ) : (
                <ul className="mailing-test-addresses__list divide-y divide-border rounded-lg border border-border">
                    {rows.map((row) => (
                        <li key={row.id} className={`flex flex-wrap items-center gap-3 p-3 text-sm ${row.disabledAt ? 'text-muted-foreground' : ''}`}>
                            <span className="font-medium">{row.address}</span>
                            <span>{row.label}</span>
                            <span>{row.operatorName}</span>
                            <span className="text-xs">
                                {row.disabledAt
                                    ? l(`Отключён ${date(row.disabledAt)}`, `Disabled ${date(row.disabledAt)}`, `Atspējota ${date(row.disabledAt)}`)
                                    : l(`Разрешён ${date(row.createdAt)}`, `Allowed ${date(row.createdAt)}`, `Atļauta ${date(row.createdAt)}`)}
                            </span>
                            {!row.disabledAt && (
                                <span className="ml-auto">
                                    <ConfirmActionDialog
                                        title={l('Отключить адрес?', 'Disable the address?', 'Atspējot adresi?')}
                                        description={l(
                                            `${row.address} больше нельзя будет выбрать для тестов. Тест, ещё не дошедший до отправки, не уйдёт. Журнал прошлых тестов сохранится.`,
                                            `${row.address} can no longer be chosen for tests. A test not yet sent will not leave. The journal of past tests is kept.`,
                                            `${row.address} vairs nevarēs izvēlēties testiem. Vēl nenosūtīts tests neaizies. Iepriekšējo testu žurnāls saglabāsies.`)}
                                        confirmLabel={l('Отключить', 'Disable', 'Atspējot')}
                                        cancelLabel={l('Отмена', 'Cancel', 'Atcelt')}
                                        onConfirm={() => void mutate(`/api/admin/mailings/test-addresses/${encodeURIComponent(row.id)}`, { method: 'DELETE' },
                                            l('Адрес отключён.', 'The address is disabled.', 'Adrese ir atspējota.'))}
                                        trigger={<Button size="sm" variant="outline" disabled={busy}>{l('Отключить', 'Disable', 'Atspējot')}</Button>} />
                                </span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </main>
    );
}
