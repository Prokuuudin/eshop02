'use client';

import { useState } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import LocalizedLink from '@/components/LocalizedLink';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { templateContentFromDraft } from '@/lib/mailings/saved-mail';
import { MAILINGS_PATH } from './mailing-model';
import { testAddressEmptyHint, testAddressLoadError, testErrorMessage, testResultMessage, type TestTone } from './test-send-model';
import type { DraftPersistence } from './useDraftPersistence';

type Address = { id: string; address: string; label: string };
type RecentTest = { id: string; createdAt: string; subject: string; delivery: { status: string; reason: string | null; emailMask: string | null } | null };
type Notice = { tone: TestTone; text: string };

/** The last address a test went to (its id only), offered first while it stays allowed. */
const LAST_TEST_ADDRESS_KEY = 'eshop_mailings_last_test_address';
const lastTestAddress = (): string => { try { return localStorage.getItem(LAST_TEST_ADDRESS_KEY) ?? ''; } catch { return ''; } };
const rememberTestAddress = (id: string) => { try { localStorage.setItem(LAST_TEST_ADDRESS_KEY, id); } catch { /* storage unavailable */ } };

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
        setCanManage(false);
        const res = await fetch('/api/admin/mailings/test-addresses?scope=mine').catch(() => null);
        const data = res?.ok ? await res.json().catch(() => null) as { addresses?: Address[]; canManage?: boolean } | null : null;
        const list = Array.isArray(data?.addresses) ? data.addresses : [];
        setAddresses(list);
        setCanManage(data?.canManage === true);
        // Only an address still on the caller's allowlist is preselected; the server checks again.
        const last = lastTestAddress();
        setChosen((current) => list.some((entry) => entry.id === current) ? current
            : list.some((entry) => entry.id === last) ? last : list.length === 1 ? list[0].id : '');
        if (!Array.isArray(data?.addresses)) setNotice({ tone: 'error', text: testAddressLoadError(res?.status, l) });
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
                rememberTestAddress(chosen);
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
                <Send className="mr-1 h-4 w-4" aria-hidden />{l('Тестовое письмо', 'Test letter', 'Testa vēstule')}
            </Button>
            <Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value); }}>
                <DialogContent className="mailing-test sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{l('Тестовое письмо', 'Test letter', 'Testa vēstule')}</DialogTitle>
                        <DialogDescription>
                            {l(
                                'Одно письмо в текущем виде с пометкой «[Тест]». Карточка кабинета и вложения не отправляются.',
                                'One letter as it is now, marked «[Тест]». The account card and attachments are not sent.',
                                'Viena vēstule pašreizējā veidā ar atzīmi «[Тест]». Konta kartīte un pielikumi netiek sūtīti.'
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    {addresses === null ? (
                        <p className="text-sm text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>
                    ) : addresses.length === 0 ? (
                        notice ? null : <p role="status" className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                            {testAddressEmptyHint(canManage, l)}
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
