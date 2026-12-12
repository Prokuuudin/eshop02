'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { templateContentFromDraft } from '@/lib/mailings/saved-mail';
import { MAILINGS_PATH } from './mailing-model';
import { testErrorMessage, testResultMessage, type TestTone } from './test-send-model';
import type { DraftPersistence } from './useDraftPersistence';

type Address = { id: string; address: string; label: string };
type RecentTest = { id: string; createdAt: string; subject: string; delivery: { status: string; reason: string | null; emailMask: string | null } | null };
type Notice = { tone: TestTone; text: string };

const toneClass = (tone: TestTone) => tone === 'ok' ? 'text-green-700 dark:text-green-400' : tone === 'warn' ? 'text-amber-700 dark:text-amber-300' : 'text-destructive';

/**
 * «Отправить тестовое письмо» (stage 5c): the letter of the form as it is now, to exactly one
 * address from the operator's allowlist, after a confirmation. Nothing in the draft, the history
 * of campaigns, consents or account cards changes. A retry after a lost answer repeats the same
 * request key, so it cannot send a second letter.
 */
export function SendTestEmail({ draft }: { draft: DraftPersistence }): React.ReactElement {
    const { l, locale } = useAdminLocale();
    const [open, setOpen] = useState(false);
    const [addresses, setAddresses] = useState<Address[] | null>(null);
    const [canManage, setCanManage] = useState(false);
    const [recent, setRecent] = useState<RecentTest[]>([]);
    const [chosen, setChosen] = useState('');
    const [key, setKey] = useState<string | null>(null);
    const [needsConfirm, setNeedsConfirm] = useState(false);
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);

    const loadRecent = async () => {
        const res = await fetch('/api/admin/mailings/test').catch(() => null);
        const data = res?.ok ? await res.json().catch(() => null) as { tests?: RecentTest[] } | null : null;
        setRecent(Array.isArray(data?.tests) ? data.tests.slice(0, 5) : []);
    };
    const start = async () => {
        setOpen(true);
        setNotice(null);
        setNeedsConfirm(false);
        setConfirmed(false);
        setKey(null);
        setAddresses(null);
        const res = await fetch('/api/admin/mailings/test-addresses?scope=mine').catch(() => null);
        const data = res?.ok ? await res.json().catch(() => null) as { addresses?: Address[]; canManage?: boolean } | null : null;
        const list = Array.isArray(data?.addresses) ? data.addresses : [];
        setAddresses(list);
        setCanManage(data?.canManage === true);
        setChosen((current) => list.some((entry) => entry.id === current) ? current : list.length === 1 ? list[0].id : '');
        if (!res?.ok) setNotice({ tone: 'error', text: testErrorMessage({ error: res?.status === 403 ? 'forbidden' : 'network' }, l) });
        void loadRecent();
    };
    const send = async () => {
        if (!chosen) return;
        const requestKey = key ?? crypto.randomUUID();
        setKey(requestKey);
        setBusy(true);
        setNotice(null);
        try {
            const res = await fetch('/api/admin/mailings/test', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey },
                body: JSON.stringify({
                    scenario: draft.scenario, content: templateContentFromDraft(draft.content), testAddressId: chosen,
                    accountPromo: draft.scenario === 'marketing' && draft.content.audience?.kind === 'accounts',
                    ...(needsConfirm && confirmed ? { confirmAfterUnknown: true } : {}),
                }),
            });
            const data = await res.json().catch(() => ({})) as Record<string, unknown>;
            if (res.status >= 500) {
                // The answer may be lost after the letter left: keep the key for a safe retry.
                setNotice({ tone: 'error', text: testErrorMessage({ error: 'internal_error' }, l) });
                return;
            }
            setKey(null);
            if (res.ok) {
                setNeedsConfirm(false);
                setConfirmed(false);
                setNotice(testResultMessage(typeof data.status === 'string' ? data.status : null, typeof data.reason === 'string' ? data.reason : null, l));
                void loadRecent();
                return;
            }
            if (data.error === 'previous_test_unknown') setNeedsConfirm(true);
            setNotice({ tone: data.error === 'previous_test_unknown' ? 'warn' : 'error', text: testErrorMessage(data as Parameters<typeof testErrorMessage>[0], l) });
        } catch {
            setNotice({ tone: 'error', text: testErrorMessage({ error: 'network' }, l) });
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Button type="button" size="sm" variant="ghost" onClick={() => void start()}>
                {l('Отправить тестовое письмо', 'Send a test letter', 'Nosūtīt testa vēstuli')}
            </Button>
            <Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value); }}>
                <DialogContent className="mailing-test sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{l('Тестовое письмо', 'Test letter', 'Testa vēstule')}</DialogTitle>
                        <DialogDescription>
                            {l(
                                'Письмо из формы в текущем виде — одно письмо на выбранный адрес из вашего списка. В теме — «[Тест]», вместо данных клиента — пример (Anna Test). Ссылка отписки в подвале ведёт на информационную страницу, а не на отписку клиента. Карточка кабинета и вложения не отправляются. Черновик, история рассылок и согласия не меняются.',
                                'The letter of the form as it is now — one letter to the chosen address from your list. The subject starts with «[Тест]», a sample (Anna Test) replaces the client data. The unsubscribe link in the footer opens an information page, not a client unsubscribe. The account card and attachments are not sent. The draft, the mailing history and consents do not change.',
                                'Formas vēstule pašreizējā veidā — viena vēstule uz izvēlēto adresi no jūsu saraksta. Tēmā — «[Тест]», klienta datu vietā — paraugs (Anna Test). Atrakstīšanās saite kājenē atver informatīvu lapu, nevis klienta atrakstīšanos. Konta kartīte un pielikumi netiek sūtīti. Melnraksts, izsūtņu vēsture un piekrišanas nemainās.'
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    {addresses === null ? (
                        <p className="text-sm text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>
                    ) : addresses.length === 0 ? (
                        <p role="status" className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                            {l('Для вас нет разрешённых тестовых адресов. Их добавляет администратор.', 'No test addresses are allowed for you. An administrator adds them.', 'Jums nav atļautu testa adrešu. Tās pievieno administrators.')}
                        </p>
                    ) : (
                        <fieldset className="mailing-test__addresses space-y-2">
                            <legend className="mb-1 text-sm font-medium">{l('Куда отправить', 'Send to', 'Kur sūtīt')}</legend>
                            <RadioGroup value={chosen} onValueChange={(value) => { setChosen(value); setKey(null); setNeedsConfirm(false); setConfirmed(false); }}>
                                {addresses.map((entry) => (
                                    <label key={entry.id} htmlFor={`mailing-test-${entry.id}`} className="flex cursor-pointer items-center gap-2 text-sm">
                                        <RadioGroupItem id={`mailing-test-${entry.id}`} value={entry.id} />
                                        <span>{entry.address}</span>
                                        <span className="text-xs text-muted-foreground">{entry.label}</span>
                                    </label>
                                ))}
                            </RadioGroup>
                        </fieldset>
                    )}
                    {canManage && (
                        <LocalizedLink href={`${MAILINGS_PATH}/test-addresses`} target="_blank" className="text-xs underline">
                            {l('Управление тестовыми адресами', 'Manage test addresses', 'Pārvaldīt testa adreses')}
                        </LocalizedLink>
                    )}
                    {needsConfirm && (
                        <Checkbox checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)}
                            label={l('Я проверил ящик и отправляю ещё одно письмо', 'I checked the mailbox and send one more letter', 'Es pārbaudīju pastkastīti un sūtu vēl vienu vēstuli')} />
                    )}
                    {notice && <p role={notice.tone === 'ok' ? 'status' : 'alert'} className={`text-sm ${toneClass(notice.tone)}`}>{notice.text}</p>}
                    {recent.length > 0 && (
                        <div className="mailing-test__recent space-y-1 border-t border-border pt-2">
                            <p className="text-xs font-medium">{l('Ваши последние тесты', 'Your recent tests', 'Jūsu pēdējie testi')}</p>
                            <ul className="space-y-1 text-xs text-muted-foreground">
                                {recent.map((test) => (
                                    <li key={test.id}>
                                        {new Date(test.createdAt).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })} · {test.delivery?.emailMask ?? '—'} ·{' '}
                                        <span className={toneClass(testResultMessage(test.delivery?.status, test.delivery?.reason, l).tone)}>
                                            {testResultMessage(test.delivery?.status, test.delivery?.reason, l).text}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    <DialogFooter>
                        <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{l('Закрыть', 'Close', 'Aizvērt')}</Button>
                        <Button disabled={busy || !chosen || (needsConfirm && !confirmed)} onClick={() => void send()}>
                            {key ? l('Повторить отправку', 'Retry sending', 'Atkārtot sūtīšanu') : l('Отправить тест', 'Send the test', 'Nosūtīt testu')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
