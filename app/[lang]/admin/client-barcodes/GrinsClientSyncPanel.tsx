'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { GrinsClientSyncStatus } from '@/app/api/admin/grins-client-sync/route';

type Localize = (ru: string, en: string, lv: string) => string;
type Props = {
    locale: string;
    l: Localize;
    /** Shows the card in the client list below (fills the search box). */
    onShowCard?: (card: string) => void;
};

/** Category → [RU, EN, LV] label and what the administrator should do. */
const CATEGORY: Record<string, { label: [string, string, string]; action: [string, string, string] }> = {
    CARD_IDENTITY_CONFLICT: {
        label: ['Карта в Pro у человека с другим именем', 'Card in Pro belongs to a person with another name', 'Karte Pro pieder personai ar citu vārdu'],
        action: ['Выяснить владельца карты; исправить имя в GrinS или Pro, при перевыдаче — заменить карту.', 'Find out who owns the card; correct the name in GrinS or Pro, replace the card if it was reissued.', 'Noskaidrojiet kartes īpašnieku; labojiet vārdu GrinS vai Pro, ja karte izsniegta atkārtoti — nomainiet to.'],
    },
    BLOCKED_IN_GRINS: {
        label: ['Клиент заблокирован в GrinS', 'Client is blocked in GrinS', 'Klients bloķēts GrinS'],
        action: ['Отозвать карту в Pro или снять блокировку в GrinS.', 'Revoke the card in Pro or unblock the client in GrinS.', 'Atsauciet karti Pro vai atbloķējiet klientu GrinS.'],
    },
    GRINS_DUPLICATE_CARD: {
        label: ['Номер карты повторяется в GrinS', 'Card number repeats in GrinS', 'Kartes numurs GrinS atkārtojas'],
        action: ['Оставить номер только у одного клиента в GrinS.', 'Keep the number on one client only in GrinS.', 'Atstājiet numuru tikai vienam klientam GrinS.'],
    },
    PRO_CARD_NOT_IN_GRINS: {
        label: ['Карта Pro отсутствует в GrinS', 'Pro card is missing in GrinS', 'Pro kartes nav GrinS'],
        action: ['Завести клиента в GrinS или отозвать карту в Pro.', 'Add the client in GrinS or revoke the card in Pro.', 'Izveidojiet klientu GrinS vai atsauciet karti Pro.'],
    },
    LINK_CARD_BY_EMAIL: {
        label: ['Новая карта: email уже у аккаунта Pro без карты', 'New card: e-mail already used by a Pro account without a card', 'Jauna karte: e-pasts jau ir Pro kontam bez kartes'],
        action: ['Если это один человек — привязать карту в Pro (объединение аккаунтов).', 'If it is the same person, link the card in Pro (account merge).', 'Ja tā ir viena persona — piesaistiet karti Pro (kontu apvienošana).'],
    },
    NEW_EMAIL_HAS_OTHER_CARD: {
        label: ['Новая карта: email у аккаунта с другой картой', 'New card: e-mail belongs to an account with another card', 'Jauna karte: e-pasts pieder kontam ar citu karti'],
        action: ['Выяснить, чей адрес, и исправить email в GrinS.', 'Find out whose address it is and correct the e-mail in GrinS.', 'Noskaidrojiet, kam pieder adrese, un labojiet e-pastu GrinS.'],
    },
    NEW_EMAIL_SHARED_IN_GRINS: {
        label: ['Новая карта: один email на нескольких картах GrinS', 'New card: one e-mail on several GrinS cards', 'Jauna karte: viens e-pasts vairākām GrinS kartēm'],
        action: ['Оставить email только у одной карты в GrinS.', 'Keep the e-mail on one card only in GrinS.', 'Atstājiet e-pastu tikai vienai kartei GrinS.'],
    },
    NEW_CARD_HELD_BY_COMPANY: {
        label: ['Новая карта уже у компании в Pro', 'New card is already held by a company in Pro', 'Jaunā karte jau pieder uzņēmumam Pro'],
        action: ['Проверить карточку компании; завести клиента вручную при необходимости.', 'Check the company record; add the client manually if needed.', 'Pārbaudiet uzņēmuma ierakstu; ja vajag, izveidojiet klientu manuāli.'],
    },
    NEW_COMPANY_CONFIRM_TYPE: {
        label: ['Новая карта: похоже на юрлицо', 'New card: looks like a company', 'Jauna karte: izskatās pēc juridiskas personas'],
        action: ['Подтвердить тип клиента и завести в Pro вручную.', 'Confirm the client type and add it in Pro manually.', 'Apstipriniet klienta veidu un izveidojiet to Pro manuāli.'],
    },
    NEW_NAME_HAS_DIGITS: {
        label: ['Новая карта: цифры в имени', 'New card: digits in the name', 'Jauna karte: cipari vārdā'],
        action: ['Исправить имя в GrinS — клиент попадёт в следующую синхронизацию.', 'Correct the name in GrinS; the client is picked up by the next sync.', 'Labojiet vārdu GrinS — klients tiks pievienots nākamajā sinhronizācijā.'],
    },
    NEW_NAME_ENCODING: {
        label: ['Новая карта: нестандартные символы в имени', 'New card: unusual characters in the name', 'Jauna karte: nestandarta rakstzīmes vārdā'],
        action: ['Исправить написание имени в GrinS.', 'Correct the spelling of the name in GrinS.', 'Labojiet vārda rakstību GrinS.'],
    },
    DORMANT_EMAIL_CHANGE: {
        label: ['Email в GrinS отличается от Pro', 'E-mail in GrinS differs from Pro', 'E-pasts GrinS atšķiras no Pro'],
        action: ['Уточнить адрес у клиента: email определяет, кто получит ссылку активации.', 'Confirm the address with the client: the e-mail decides who receives the activation link.', 'Precizējiet adresi ar klientu: e-pasts nosaka, kas saņems aktivizācijas saiti.'],
    },
    DORMANT_EMAIL_ADD: {
        label: ['Добавить email спящему аккаунту', 'Add an e-mail to a dormant account', 'Pievienot e-pastu neaktīvam kontam'],
        action: ['Если адрес свободен и принадлежит клиенту — внести в карточку клиента.', 'If the address is free and belongs to the client, add it to the client record.', 'Ja adrese ir brīva un pieder klientam — ievadiet to klienta kartītē.'],
    },
};

const STATUS: Record<string, [string, string, string]> = {
    completed: ['Выполнена', 'Completed', 'Izpildīta'],
    skipped: ['Пропущена', 'Skipped', 'Izlaista'],
    halted: ['Остановлена проверкой', 'Stopped by a safety check', 'Apturēta ar pārbaudi'],
    failed: ['Ошибка', 'Failed', 'Kļūda'],
};

/** Daily GrinS → Pro client sync: last runs and the open conflicts (read-only). */
export default function GrinsClientSyncPanel({ locale, l, onShowCard }: Props): React.ReactElement | null {
    const [status, setStatus] = useState<GrinsClientSyncStatus | null>(null);
    const [error, setError] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const bodyId = useId();

    const load = useCallback(async () => {
        try {
            const res = await fetch('/api/admin/grins-client-sync', { cache: 'no-store' });
            if (!res.ok) throw new Error(String(res.status));
            setStatus(await res.json() as GrinsClientSyncStatus);
            setError(false);
        } catch {
            setError(true);
        }
    }, []);
    useEffect(() => { queueMicrotask(() => void load()); }, [load]);

    const tr = (v: [string, string, string]) => l(v[0], v[1], v[2]);
    const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(locale) : '—');
    const last = status?.lastRun ?? null;
    const lastBad = last && (last.status === 'halted' || last.status === 'failed');
    const conflicts = status?.conflicts ?? [];

    return (
        <section className="grins-client-sync rounded-xl border border-border bg-card shadow-sm overflow-hidden">
            <button
                type="button"
                aria-expanded={expanded}
                aria-controls={bodyId}
                onClick={() => setExpanded((open) => !open)}
                className={`grins-client-sync__header flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${expanded ? 'border-b border-border' : ''}`}
            >
                <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-foreground">{l('Синхронизация клиентов GrinS', 'GrinS client sync', 'GrinS klientu sinhronizācija')}</span>
                        {last && <Badge variant={lastBad ? 'destructive' : 'secondary'}>{tr(STATUS[last.status] ?? STATUS.failed)}</Badge>}
                        {conflicts.length > 0 && (
                            <Badge variant="outline">{l('Конфликтов', 'Conflicts', 'Konflikti')}: {conflicts.length}</Badge>
                        )}
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                        {error
                            ? l('Статус недоступен.', 'Status unavailable.', 'Statuss nav pieejams.')
                            : `${l('Последняя успешная', 'Last successful', 'Pēdējā veiksmīgā')}: ${when(status?.lastSuccess?.finishedAt)}`}
                    </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <span className="hidden sm:inline">{expanded ? l('Свернуть', 'Collapse', 'Sakļaut') : l('Развернуть', 'Expand', 'Izvērst')}</span>
                    <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
                </span>
            </button>

            {expanded && (
                <div id={bodyId} className="grins-client-sync__body space-y-4 px-5 py-4 text-sm">
                    <p className="text-muted-foreground">
                        {l(
                            'Каждый вечер новые клиенты GrinS с картой и email создаются в Pro как неактивированные аккаунты; пустые телефоны и диакритика дополняются. Остальное — в списке ниже. Приглашения не отправляются.',
                            'Every evening new GrinS clients with a card and e-mail are created in Pro as not yet activated accounts; empty phones and diacritics are completed. Everything else is listed below. No invitations are sent.',
                            'Katru vakaru jaunie GrinS klienti ar karti un e-pastu tiek izveidoti Pro kā neaktivizēti konti; tukši tālruņi un diakritiskās zīmes tiek papildinātas. Pārējais ir sarakstā zemāk. Ielūgumi netiek sūtīti.'
                        )}
                    </p>

                    {last ? (
                        <dl className="grins-client-sync__summary grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
                            <dt className="text-muted-foreground">{l('Последний запуск', 'Last run', 'Pēdējā palaišana')}</dt>
                            <dd>{when(last.finishedAt)}</dd>
                            <dt className="text-muted-foreground">{l('Добавлено клиентов', 'Clients added', 'Pievienoti klienti')}</dt>
                            <dd>{last.counts?.created ?? 0}</dd>
                            <dt className="text-muted-foreground">{l('Телефонов дополнено', 'Phones completed', 'Papildināti tālruņi')}</dt>
                            <dd>{last.counts?.phoneFilled ?? 0}</dd>
                            <dt className="text-muted-foreground">{l('Имён исправлено', 'Names corrected', 'Laboti vārdi')}</dt>
                            <dd>{last.counts?.nameFixed ?? 0}</dd>
                            {last.reason && (
                                <>
                                    <dt className="text-muted-foreground">{l('Причина', 'Reason', 'Iemesls')}</dt>
                                    <dd className={`col-span-1 sm:col-span-3 ${lastBad ? 'text-red-600 dark:text-red-400' : ''}`}>{last.reason}</dd>
                                </>
                            )}
                        </dl>
                    ) : (
                        <p className="text-muted-foreground">{l('Синхронизация ещё не запускалась.', 'The sync has not run yet.', 'Sinhronizācija vēl nav palaista.')}</p>
                    )}

                    <div>
                        <h3 className="mb-2 font-semibold">
                            {l('Нерешённые конфликты', 'Open conflicts', 'Neatrisinātie konflikti')} ({conflicts.length})
                        </h3>
                        {conflicts.length === 0 ? (
                            <p className="text-muted-foreground">{l('Конфликтов нет.', 'No conflicts.', 'Konfliktu nav.')}</p>
                        ) : (
                            <div className="max-h-96 overflow-auto rounded-lg border border-border">
                                <table className="grins-client-sync__table w-full text-left text-sm">
                                    <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                                        <tr>
                                            <th className="px-3 py-2">{l('Карта', 'Card', 'Karte')}</th>
                                            <th className="px-3 py-2">{l('Что случилось', 'Issue', 'Problēma')}</th>
                                            <th className="px-3 py-2">{l('Что сделать', 'What to do', 'Kas jādara')}</th>
                                            <th className="px-3 py-2">{l('С', 'Since', 'Kopš')}</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border">
                                        {conflicts.map((c) => {
                                            const meta = CATEGORY[c.category];
                                            return (
                                                <tr key={`${c.category}:${c.card}`}>
                                                    <td className="px-3 py-2 font-mono">
                                                        {onShowCard ? (
                                                            <Button variant="link" size="sm" className="h-auto p-0 font-mono" onClick={() => onShowCard(c.card)}>{c.card}</Button>
                                                        ) : c.card}
                                                    </td>
                                                    <td className="px-3 py-2">{meta ? tr(meta.label) : c.category}</td>
                                                    <td className="px-3 py-2 text-muted-foreground">{meta ? tr(meta.action) : ''}</td>
                                                    <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">{new Date(c.firstSeenAt).toLocaleDateString(locale)}</td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <p className="mt-2 text-xs text-muted-foreground">
                            {l(
                                'Конфликт исчезает из списка сам, когда данные исправлены в GrinS или Pro.',
                                'A conflict disappears by itself once the data is corrected in GrinS or Pro.',
                                'Konflikts pazūd no saraksta pats, kad dati ir laboti GrinS vai Pro.'
                            )}
                        </p>
                    </div>
                </div>
            )}
        </section>
    );
}
