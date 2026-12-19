'use client';

import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { RefundBlock, ReturnRefund } from '@/lib/return-refund';
import type { ReturnDecision, ReturnDecisionResult, ReturnRequest, ReturnStatus } from '@/lib/returns-store';
import { formatEuro } from '@/lib/utils';

type L = (ru: string, en: string, lv: string) => string;

const MIN_REASON_LENGTH = 10;

/** Text for the error codes of PATCH /api/returns/:id. */
export function returnDecisionErrorText(l: L, code: string | undefined): string {
    switch (code) {
        case 'refund_blocked':
            return l('Денежный возврат по этому заказу сейчас невозможен.', 'No money can be refunded for this order now.', 'Šim pasūtījumam naudu tagad atmaksāt nevar.');
        case 'refund_amount_changed':
            return l('Сумма пересчитана. Проверьте её и подтвердите ещё раз.', 'The amount has been recalculated. Check it and confirm again.', 'Summa ir pārrēķināta. Pārbaudiet to un apstipriniet vēlreiz.');
        case 'refund_confirmation_required':
            return l('Сумма предварительная. Сначала подтвердите окончательную сумму.', 'The amount is preliminary. Confirm the final amount first.', 'Summa ir provizoriska. Vispirms apstipriniet galīgo summu.');
        case 'refund_exceeds_remaining':
            return l('Сумма больше оплаченного и ещё не возвращённого остатка.', 'The amount is more than what was paid and not refunded yet.', 'Summa pārsniedz samaksāto un vēl neatmaksāto atlikumu.');
        case 'refund_reason_required':
            return l(`Укажите причину изменения суммы — не короче ${MIN_REASON_LENGTH} символов.`, `Give the reason for changing the amount, at least ${MIN_REASON_LENGTH} characters.`, `Norādiet summas maiņas iemeslu, vismaz ${MIN_REASON_LENGTH} rakstzīmes.`);
        case 'invalid_refund_amount':
            return l('Введите сумму с точностью до цента.', 'Enter the amount to the cent.', 'Ievadiet summu ar centu precizitāti.');
        case 'nothing_to_refund':
            return l('Возвращать деньги по этой заявке не нужно: сумма равна нулю. Выберите «Одобрен» или «Завершён».', 'There is no money to refund for this request: the amount is zero. Choose “Approved” or “Completed”.', 'Šim pieteikumam nav ko atmaksāt: summa ir nulle. Izvēlieties “Apstiprināts” vai “Pabeigts”.');
        case 'return_closed':
            return l('Статус этой заявки уже нельзя изменить таким образом. Обновите страницу.', 'The status of this request can no longer be changed this way. Reload the page.', 'Šī pieteikuma statusu tā vairs nevar mainīt. Pārlādējiet lapu.');
        case 'quantity_exceeds_order':
            return l('По другим возвратам этого заказа уже приняты эти товары — количество превышает купленное.', 'Other returns of this order already cover these items — the quantity exceeds what was bought.', 'Citi šī pasūtījuma atgriešanas pieteikumi jau ietver šīs preces — daudzums pārsniedz nopirkto.');
        case 'item_not_in_order':
            return l('Товара из заявки больше нет в заказе.', 'A product of the request is no longer in the order.', 'Pieteikuma preces pasūtījumā vairs nav.');
        case 'return_stock_restore_failed':
            return l('Товар не найден в каталоге, вернуть его на склад не удалось. Статус не изменён.', 'The product was not found in the catalogue, so it could not be returned to stock. The status has not changed.', 'Prece katalogā nav atrasta, to nevarēja atgriezt noliktavā. Statuss nav mainīts.');
        default:
            return l('Не удалось изменить заявку. Проверьте соединение и попробуйте ещё раз.', 'Could not update the request. Check the connection and try again.', 'Neizdevās mainīt pieteikumu. Pārbaudiet savienojumu un mēģiniet vēlreiz.');
    }
}

function blockedText(l: L, blocked: RefundBlock): string {
    switch (blocked) {
        case 'order_not_paid':
            return l('Заказ не оплачен, возвращать нечего.', 'The order has not been paid, so there is no money to refund.', 'Pasūtījums nav apmaksāts, tāpēc nav ko atmaksāt.');
        case 'order_refunded':
            return l('Деньги по заказу уже возвращены полностью.', 'The order has already been refunded in full.', 'Nauda par pasūtījumu jau ir pilnībā atmaksāta.');
        case 'over_refunded':
            return l('По прошлым заявкам этого заказа уже возвращено больше, чем положено. Новый денежный возврат закрыт — разберитесь с переплатой отдельно.', 'Earlier requests of this order were refunded more than was due. A new refund is blocked — settle the overpayment separately.', 'Par šī pasūtījuma iepriekšējiem pieteikumiem jau atmaksāts vairāk, nekā pienākas. Jauna atmaksa ir bloķēta — pārmaksu nokārtojiet atsevišķi.');
        case 'order_not_found':
            return l('Заказ этой заявки не найден, рассчитать возврат нельзя.', 'The order of this request was not found, the refund cannot be calculated.', 'Šī pieteikuma pasūtījums nav atrasts, atmaksu nevar aprēķināt.');
    }
}

const parseAmount = (text: string): number | undefined =>
    /^\d+([.,]\d{1,2})?$/.test(text.trim()) ? Number(text.trim().replace(',', '.')) : undefined;

const cents = (value: number): number => Math.round(value * 100);

const NOTICE = 'rounded-lg border px-3 py-2 text-sm';
const WARNING = `${NOTICE} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100`;

/** Confirms the money side of a decision: what was paid, what is left and the final amount. */
export default function ReturnDecisionDialog({ ret, status, statusLabel, l, locale, onSubmit, onClose }: {
    ret: ReturnRequest;
    status: ReturnStatus;
    statusLabel: string;
    l: L;
    locale: string;
    onSubmit: (decision: ReturnDecision) => Promise<ReturnDecisionResult>;
    onClose: () => void;
}): React.ReactElement {
    const [refund, setRefund] = useState<ReturnRefund | null>(null);
    const [stored, setStored] = useState(ret.refundAmount);
    const [amount, setAmount] = useState('');
    const [reason, setReason] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const show = (next: ReturnRefund, storedAmount: number) => {
        setRefund(next);
        setStored(storedAmount);
        if (next.ok) setAmount((next.settled && storedAmount > 0 ? storedAmount : next.refundAmount).toFixed(2));
    };

    useEffect(() => {
        const controller = new AbortController();
        fetch(`/api/returns/${encodeURIComponent(ret.id)}`, { cache: 'no-store', signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const body = (await response.json()) as { return: { refundAmount: number }; refund: ReturnRefund };
                show(body.refund, Number(body.return.refundAmount));
            })
            .catch(() => {
                if (!controller.signal.aborted) setError(returnDecisionErrorText(l, undefined));
            });
        return () => controller.abort();
    }, [ret.id, l]);

    const known = refund?.ok ? refund : undefined;
    const blocked = known?.blocked;
    const settled = !!known?.settled && stored > 0;
    const editable = !!known && known.preliminary && !blocked;
    const value = editable ? parseAmount(amount) : settled ? stored : known?.refundAmount;
    const keepsStored = settled && value !== undefined && cents(value) === cents(stored);
    const corrected = editable && value !== undefined && !keepsStored && cents(value) !== cents(known.refundAmount);
    const replaced = !!known && !blocked && !editable && !settled && ret.status === 'approved' && stored > 0;

    const problemCode = (): string | undefined => {
        if (!known) return refund && !refund.ok ? refund.error : undefined;
        if (blocked) return undefined;
        if (value === undefined) return 'invalid_refund_amount';
        if (editable && !keepsStored && cents(value) > cents(known.remaining)) return 'refund_exceeds_remaining';
        return status === 'refunded' && value <= 0 ? 'nothing_to_refund' : undefined;
    };
    const problem = problemCode();
    const canSubmit = !!known && !busy && !problem && !(blocked && status === 'refunded')
        && (!corrected || reason.trim().length >= MIN_REASON_LENGTH);

    const submit = async () => {
        if (!canSubmit) return;
        setBusy(true);
        setError(null);
        const note = reason.trim() ? { reason: reason.trim() } : {};
        const result = await onSubmit(blocked ? { withoutRefund: true, ...note } : { confirmedRefundAmount: value, ...note });
        setBusy(false);
        if (result.ok) return onClose();
        setError(returnDecisionErrorText(l, result.error));
        // The payment or other returns changed meanwhile: show the current figures.
        if (result.refund) show(result.refund, stored);
    };

    const stockNote = ret.status === 'approved'
        ? l('Товары уже приняты на склад и повторно не добавятся.', 'The goods are already back in stock and will not be added again.', 'Preces jau ir noliktavā un atkārtoti netiks pievienotas.')
        : status === 'completed'
            ? l('При этом статусе товары на склад не добавляются. Чтобы принять их, сначала одобрите заявку.', 'This status does not add the goods to stock. To accept them, approve the request first.', 'Šis statuss preces noliktavai nepievieno. Lai tās pieņemtu, vispirms apstipriniet pieteikumu.')
            : l('Товары из заявки вернутся на склад.', 'The goods of the request will be returned to stock.', 'Pieteikuma preces tiks atgrieztas noliktavā.');

    const figures: Array<[string, number]> = known && blocked !== 'order_not_found' ? [
        [l('Оплачено за товары', 'Paid for the goods', 'Samaksāts par precēm'), known.paid],
        [l('Уже возвращено по другим заявкам', 'Already refunded by other requests', 'Jau atmaksāts par citiem pieteikumiem'), known.refundedBefore],
        ...(blocked ? [] : [
            [l('Остаток, который можно вернуть', 'Left to refund', 'Atlikums, ko var atmaksāt'), known.remaining],
            [known.preliminary ? l('Предварительный расчёт', 'Preliminary calculation', 'Provizorisks aprēķins') : l('Рассчитано по заказу', 'Calculated from the order', 'Aprēķināts pēc pasūtījuma'), known.refundAmount],
        ] as Array<[string, number]>),
    ] : [];

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
            <DialogContent className="return-decision max-h-[85vh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{l('Решение по возврату', 'Return decision', 'Lēmums par atgriešanu')}: {statusLabel}</DialogTitle>
                    <DialogDescription>
                        {l('Заказ', 'Order', 'Pasūtījums')} {ret.orderId} · {ret.firstName} {ret.lastName}
                    </DialogDescription>
                </DialogHeader>

                {!refund && !error && (
                    <p role="status" className="return-decision__loading text-sm text-muted-foreground">{l('Расчёт суммы…', 'Calculating the amount…', 'Aprēķina summu…')}</p>
                )}

                {known && (
                    <div className="return-decision__body space-y-4">
                        {blocked && (
                            <p role="alert" className={`return-decision__blocked ${NOTICE} border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200`}>
                                {blockedText(l, blocked)}{' '}
                                {status === 'refunded'
                                    ? l('Принять товар без денег можно статусом «Одобрен».', 'To accept the goods without money, use “Approved”.', 'Lai pieņemtu preces bez naudas, izmantojiet “Apstiprināts”.')
                                    : l('Заявку можно провести только без возврата денег.', 'The request can only be processed without a refund.', 'Pieteikumu var apstrādāt tikai bez naudas atmaksas.')}
                            </p>
                        )}
                        {editable && !settled && (
                            <p role="alert" className={`return-decision__preliminary ${WARNING}`}>
                                {known.preliminaryReason === 'paid_above_goods' ? l(
                                    'Сумма предварительная: за заказ оплачено больше стоимости товаров, например НДС добавлялся сверху. Здесь учтены только цены товаров и скидка заказа. Проверьте документы заказа и подтвердите окончательную сумму.',
                                    'The amount is preliminary: more was paid for the order than its goods cost, for example VAT was added on top. Only the prices of the goods and the discount of the order are counted here. Check the documents of the order and confirm the final amount.',
                                    'Summa ir provizoriska: par pasūtījumu samaksāts vairāk nekā preču vērtība, piemēram, PVN tika pieskaitīts klāt. Šeit ņemtas vērā tikai preču cenas un pasūtījuma atlaide. Pārbaudiet pasūtījuma dokumentus un apstipriniet galīgo summu.'
                                ) : l(
                                    'Сумма предварительная: в заказе не сохранено, на какие товары действовала скидка. Здесь она разложена на все товары пропорционально. Проверьте условия заказа и подтвердите окончательную сумму.',
                                    'The amount is preliminary: the order does not say which goods were discounted. Here the discount is spread over all goods proportionally. Check the terms of the order and confirm the final amount.',
                                    'Summa ir provizoriska: pasūtījumā nav saglabāts, kurām precēm bija atlaide. Šeit tā proporcionāli sadalīta pa visām precēm. Pārbaudiet pasūtījuma nosacījumus un apstipriniet galīgo summu.'
                                )}
                            </p>
                        )}
                        {replaced && (
                            <p role="alert" className={`return-decision__replaced ${WARNING}`}>
                                {l(
                                    `При одобрении была указана сумма ${formatEuro(stored, locale)}. По текущему расчёту она не подходит и будет заменена.`,
                                    `${formatEuro(stored, locale)} was set when the request was approved. It no longer fits the calculation and will be replaced.`,
                                    `Apstiprinot tika norādīta summa ${formatEuro(stored, locale)}. Pēc pašreizējā aprēķina tā neder un tiks aizstāta.`
                                )}
                            </p>
                        )}

                        <dl className="return-decision__figures divide-y divide-border rounded-lg border border-border text-sm">
                            {figures.map(([label, sum]) => (
                                <div key={label} className="flex justify-between gap-4 px-3 py-2">
                                    <dt className="text-muted-foreground">{label}</dt>
                                    <dd className="tabular-nums text-foreground">{formatEuro(sum, locale)}</dd>
                                </div>
                            ))}
                            {!editable && (
                                <div className="flex justify-between gap-4 px-3 py-2 font-semibold">
                                    <dt>{l('К возврату клиенту', 'To refund to the customer', 'Atmaksāt klientam')}</dt>
                                    <dd className="return-decision__amount tabular-nums">{formatEuro(blocked ? 0 : value ?? 0, locale)}</dd>
                                </div>
                            )}
                        </dl>

                        {editable && (
                            <div className="return-decision__final space-y-3">
                                <label className="block space-y-1 text-sm font-medium text-foreground">
                                    <span>{l('Окончательная сумма возврата, €', 'Final refund amount, €', 'Galīgā atmaksas summa, €')}</span>
                                    <Input inputMode="decimal" value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value)} />
                                </label>
                                <label className="block space-y-1 text-sm font-medium text-foreground">
                                    <span>
                                        {corrected
                                            ? l(`Причина изменения суммы (обязательно, от ${MIN_REASON_LENGTH} символов)`, `Reason for changing the amount (required, at least ${MIN_REASON_LENGTH} characters)`, `Summas maiņas iemesls (obligāti, vismaz ${MIN_REASON_LENGTH} rakstzīmes)`)
                                            : l('Причина (если меняете сумму)', 'Reason (if you change the amount)', 'Iemesls (ja maināt summu)')}
                                    </span>
                                    <Textarea rows={2} maxLength={1000} value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)} />
                                </label>
                            </div>
                        )}

                        <p className="return-decision__stock text-xs text-muted-foreground">{stockNote}</p>
                        {status === 'refunded' && !blocked && (
                            <p className="return-decision__payout text-xs text-muted-foreground">
                                {l('Статус не переводит деньги: перевод клиенту выполните отдельно.', 'The status does not transfer money: make the transfer to the customer separately.', 'Statuss naudu nepārskaita: pārskaitījumu klientam veiciet atsevišķi.')}
                            </p>
                        )}
                    </div>
                )}

                {(error || problem) && (
                    <p role="alert" className="return-decision__error text-sm text-red-600 dark:text-red-400">{error ?? returnDecisionErrorText(l, problem)}</p>
                )}

                <DialogFooter>
                    <Button variant="outline" disabled={busy} onClick={onClose}>{l('Отмена', 'Cancel', 'Atcelt')}</Button>
                    <Button disabled={!canSubmit} onClick={() => void submit()}>
                        {busy ? l('Сохранение…', 'Saving…', 'Saglabā…')
                            : blocked ? l('Провести без возврата денег', 'Process without a refund', 'Apstrādāt bez atmaksas')
                                : l('Подтвердить', 'Confirm', 'Apstiprināt')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
