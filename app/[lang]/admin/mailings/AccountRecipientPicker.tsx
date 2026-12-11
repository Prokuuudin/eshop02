'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAdminLocale } from '@/lib/use-admin-locale';
import type { AppExclusion, EmailExclusion, NotificationChannelChoice } from '@/lib/notification-eligibility';
import { ACCOUNT_MAX_RECIPIENTS } from './account-send-model';
import type { NotificationFilter } from './mailing-model';
import type { AccountSendState } from './useAccountSend';

type Translate = (ru: string, en: string, lv: string) => string;

export const emailReasonText = (reason: EmailExclusion, l: Translate): string => ({
    no_consent: l('нет согласия на рекламу и подписки newsletter', 'no marketing consent or newsletter sign-up', 'nav piekrišanas reklāmai un jaunumu abonementa'),
    opted_out: l('отписан от рассылок', 'unsubscribed from mailings', 'atteicies no sūtījumiem'),
    invalid_email: l('некорректный email', 'invalid email', 'nederīgs e-pasts'),
    notifications_off: l('уведомления не включены', 'notifications not enabled', 'paziņojumi nav ieslēgti'),
    channel: l('в настройках клиента нет email', 'email is not in the client’s settings', 'klienta iestatījumos nav e-pasta'),
})[reason];
const appReasonText = (reason: AppExclusion, l: Translate): string => ({
    no_consent: l('нет согласия на рекламу', 'no marketing consent', 'nav piekrišanas reklāmai'),
    opted_out: l('отписан от рассылок', 'unsubscribed from mailings', 'atteicies no sūtījumiem'),
    notifications_off: l('уведомления не включены', 'notifications not enabled', 'paziņojumi nav ieslēgti'),
    channel: l('в настройках клиента нет кабинета', 'the account is not in the client’s settings', 'klienta iestatījumos nav konta'),
})[reason];
export const reasonsText = <R extends string>(record: Record<R, number> | undefined, text: (reason: R) => string): string =>
    (Object.entries(record ?? {}) as [R, number][]).filter(([, n]) => n > 0).map(([reason, n]) => `${text(reason)} — ${n}`).join('; ');

export const channelLabel = (choice: NotificationChannelChoice, l: Translate): string => ({
    both: l('Email и личный кабинет', 'Email and the account', 'E-pasts un konts'),
    email: l('Только email', 'Email only', 'Tikai e-pasts'),
    app: l('Только личный кабинет', 'Account only', 'Tikai konts'),
})[choice];

const filterLabel = (filter: NotificationFilter, l: Translate): string => ({
    all: l('Все клиенты с аккаунтом', 'All clients with an account', 'Visi klienti ar kontu'),
    email: l('В настройках: email', 'Settings: email', 'Iestatījumos: e-pasts'),
    app: l('В настройках: кабинет', 'Settings: account', 'Iestatījumos: konts'),
    both: l('В настройках: email и кабинет', 'Settings: email and account', 'Iestatījumos: e-pasts un konts'),
    disabled: l('Уведомления не включены', 'Notifications not enabled', 'Paziņojumi nav ieslēgti'),
    promo_email: l('Можно отправить рекламный email', 'May receive marketing email', 'Drīkst saņemt reklāmas e-pastu'),
    promo_app: l('Можно показать рекламу в кабинете', 'May see promotions in the account', 'Drīkst redzēt reklāmu kontā'),
})[filter];

/** The admin's channel choice; it only narrows what each client's settings and consents allow. */
export function AccountChannelField({ state, idPrefix, disabled, hint }: {
    state: AccountSendState
    idPrefix: string
    disabled: boolean
    hint: string
}): React.ReactElement {
    const { l } = useAdminLocale();
    return (
        <div className="space-y-1">
            <label htmlFor={`${idPrefix}-channel`} className="block text-sm font-medium">{l('Каналы доставки', 'Delivery channels', 'Piegādes kanāli')}</label>
            <Select value={state.channel} disabled={disabled} onValueChange={(v) => state.setChannel(v as NotificationChannelChoice)}>
                <SelectTrigger id={`${idPrefix}-channel`} className="w-full sm:max-w-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                    {(['both', 'email', 'app'] as const).map((choice) => <SelectItem key={choice} value={choice}>{channelLabel(choice, l)}</SelectItem>)}
                </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
    );
}

/**
 * Picking clients with an account (≤ 500) with a hint per client and the server's exact counts
 * for the selection: letters (one per address) and account cards, with the reasons for the rest.
 */
export function AccountRecipientPicker({ state, filters, idPrefix, disabled }: {
    state: AccountSendState
    filters: readonly NotificationFilter[]
    idPrefix: string
    disabled: boolean
}): React.ReactElement {
    const { l } = useAdminLocale();
    const s = state;
    const preview = s.preview;
    const pages = Math.max(1, Math.ceil(s.total / s.pageSize));
    const letters = preview ? (preview.emailAddresses ?? preview.email) : 0;

    return (
        <div className="account-recipients space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                    <label htmlFor={`${idPrefix}-search`} className="block text-sm font-medium">{l('Поиск клиентов', 'Search clients', 'Meklēt klientus')}</label>
                    <Input id={`${idPrefix}-search`} value={s.search} disabled={disabled} onChange={(e) => s.setSearch(e.target.value)}
                        placeholder={l('Email, имя, телефон или карта', 'Email, name, phone or card', 'E-pasts, vārds, tālrunis vai karte')} />
                </div>
                <div className="space-y-1">
                    <label htmlFor={`${idPrefix}-filter`} className="block text-sm font-medium">{l('Показать', 'Show', 'Rādīt')}</label>
                    <Select value={s.filter} disabled={disabled} onValueChange={(v) => s.setFilter(v as NotificationFilter)}>
                        <SelectTrigger id={`${idPrefix}-filter`} className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            {filters.map((filter) => <SelectItem key={filter} value={filter}>{filterLabel(filter, l)}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
                <Button type="button" variant="outline" size="sm" disabled={disabled || s.usersLoading} onClick={s.pageSelected ? s.deselectPage : s.selectPage}>
                    {s.pageSelected ? l('Снять на странице', 'Unpick this page', 'Noņemt lapā') : l('Выбрать на странице', 'Pick this page', 'Atlasīt lapā')}
                </Button>
                <Button type="button" variant="outline" size="sm" disabled={disabled || s.selectedIds.size === 0} onClick={s.clearSelection}>
                    {l('Снять все', 'Clear all', 'Noņemt visus')}
                </Button>
                <span aria-live="polite" className="rounded-full bg-primary/10 px-2.5 py-0.5 font-medium text-primary">
                    {l(`Выбрано: ${s.selectedIds.size} (максимум ${ACCOUNT_MAX_RECIPIENTS})`, `Selected: ${s.selectedIds.size} (maximum ${ACCOUNT_MAX_RECIPIENTS})`, `Atlasīti: ${s.selectedIds.size} (ne vairāk kā ${ACCOUNT_MAX_RECIPIENTS})`)}
                </span>
            </div>

            <div className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border">
                {s.usersLoading ? (
                    <p className="px-4 py-3 text-sm text-muted-foreground">{l('Загрузка…', 'Loading…', 'Ielādē…')}</p>
                ) : s.users.length === 0 ? (
                    <p className="px-4 py-3 text-sm text-muted-foreground">{l('Клиенты не найдены', 'No clients found', 'Klienti nav atrasti')}</p>
                ) : s.users.map((u) => {
                    const plan = s.planFor(u);
                    const reachable = plan.app || plan.email;
                    const selected = s.selectedIds.has(u.id);
                    const notChosen = l('канал не выбран', 'channel not chosen', 'kanāls nav izvēlēts');
                    return (
                        <label key={u.id} className={`flex items-center gap-3 px-4 py-2.5 hover:bg-muted/50 ${reachable || selected ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                            <Checkbox checked={selected} disabled={disabled || (!reachable && !selected)} onCheckedChange={() => s.toggleUser(u.id)} />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate font-mono text-sm">{u.email}</span>
                                {u.name && <span className="block truncate text-xs text-muted-foreground">{u.name}</span>}
                                {(u.phone || u.cardNumber) && <span className="block truncate text-xs text-muted-foreground">{[u.phone, u.cardNumber].filter(Boolean).join(' · ')}</span>}
                                <span className="block text-xs">
                                    <span className={plan.email ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                                        Email: {plan.email ? '✓' : `✗ ${plan.emailReason ? emailReasonText(plan.emailReason, l) : notChosen}`}
                                    </span>
                                    {' · '}
                                    <span className={plan.app ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                                        {l('Кабинет', 'Account', 'Konts')}: {plan.app ? '✓' : `✗ ${plan.appReason ? appReasonText(plan.appReason, l) : notChosen}`}
                                    </span>
                                </span>
                            </span>
                        </label>
                    );
                })}
            </div>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
                <Button type="button" variant="outline" size="sm" disabled={s.page === 0 || s.usersLoading} onClick={() => s.setPage(s.page - 1)} aria-label={l('Назад', 'Previous', 'Atpakaļ')}>←</Button>
                <span>{s.page + 1} / {pages} · {s.total}</span>
                <Button type="button" variant="outline" size="sm" disabled={s.page + 1 >= pages || s.usersLoading} onClick={() => s.setPage(s.page + 1)} aria-label={l('Вперёд', 'Next', 'Uz priekšu')}>→</Button>
            </div>

            {s.selectedIds.size > 0 && (
                <div className="space-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs" aria-live="polite">
                    {!preview ? (
                        s.previewFailed
                            ? <p className="text-destructive">{l('Не удалось рассчитать получателей. Сервер проверит всё при отправке.', 'Could not calculate recipients. The server checks everything when sending.', 'Neizdevās aprēķināt saņēmējus. Serveris visu pārbaudīs sūtīšanas brīdī.')}</p>
                            : <p className="text-muted-foreground">{l('Расчёт получателей…', 'Calculating recipients…', 'Aprēķina saņēmējus…')}</p>
                    ) : (
                        <>
                            <p className="text-sm font-medium">
                                {l(
                                    `Писем: ${letters} · карточек в кабинете: ${preview.app} · выбрано клиентов: ${preview.selected}`,
                                    `Letters: ${letters} · account cards: ${preview.app} · clients selected: ${preview.selected}`,
                                    `Vēstules: ${letters} · kartītes kontā: ${preview.app} · atlasīti klienti: ${preview.selected}`,
                                )}
                            </p>
                            {preview.email > letters && (
                                <p className="text-muted-foreground">
                                    {l(
                                        `Аккаунтов с тем же адресом, что у другого выбранного: ${preview.email - letters} — по одному письму на адрес.`,
                                        `Accounts sharing an address with another selected one: ${preview.email - letters} — one letter per address.`,
                                        `Konti ar tādu pašu adresi kā citam atlasītajam: ${preview.email - letters} — viena vēstule katrai adresei.`,
                                    )}
                                </p>
                            )}
                            {s.sendsEmail && reasonsText(preview.emailExcluded, (r) => emailReasonText(r, l)) && <p className="text-muted-foreground">{l('Без письма', 'No letter', 'Bez vēstules')}: {reasonsText(preview.emailExcluded, (r) => emailReasonText(r, l))}</p>}
                            {s.createsCard && reasonsText(preview.appExcluded, (r) => appReasonText(r, l)) && <p className="text-muted-foreground">{l('Без карточки в кабинете', 'No account card', 'Bez konta kartītes')}: {reasonsText(preview.appExcluded, (r) => appReasonText(r, l))}</p>}
                            {(preview.channelNotChosen.app + preview.channelNotChosen.email) > 0 && (
                                <p className="text-muted-foreground">
                                    {l(
                                        `Не выбранный вами канал: email — ${preview.channelNotChosen.email}, кабинет — ${preview.channelNotChosen.app}`,
                                        `Channel you did not choose: email — ${preview.channelNotChosen.email}, account — ${preview.channelNotChosen.app}`,
                                        `Jūsu neizvēlētais kanāls: e-pasts — ${preview.channelNotChosen.email}, konts — ${preview.channelNotChosen.app}`,
                                    )}
                                </p>
                            )}
                            {preview.ineligibleSkipped > 0 && (
                                <p className="text-muted-foreground">{l(`Не являются активными клиентами: ${preview.ineligibleSkipped}`, `Not active customers: ${preview.ineligibleSkipped}`, `Nav aktīvi klienti: ${preview.ineligibleSkipped}`)}</p>
                            )}
                            {preview.unreachableIds.length > 0 && (
                                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs text-amber-700 dark:text-amber-400" disabled={disabled} onClick={s.removeUnreachable}>
                                    {l(`Убрать из выбора тех, кто ничего не получит (${preview.unreachableIds.length})`, `Remove those who will receive nothing (${preview.unreachableIds.length})`, `Noņemt tos, kuri neko nesaņems (${preview.unreachableIds.length})`)}
                                </Button>
                            )}
                            {!preview.unsubscribeAvailable && (
                                <p className="font-medium text-destructive">
                                    {l('Рекламный email сейчас нельзя отправить: не настроена ссылка отписки (NEWSLETTER_UNSUB_SECRET).', 'Marketing email cannot be sent now: the unsubscribe link is not configured (NEWSLETTER_UNSUB_SECRET).', 'Reklāmas e-pastu pašlaik nevar nosūtīt: nav iestatīta atteikšanās saite (NEWSLETTER_UNSUB_SECRET).')}
                                </p>
                            )}
                        </>
                    )}
                </div>
            )}
        </div>
    );
}
