'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/lib/toast-context';
import { useReturnsStore, RETURN_REASON_LABELS, type ReturnReason } from '@/lib/returns-store';
import type { Order } from '@/lib/orders-store';
import { formatEuro } from '@/lib/utils';
import { useTranslation } from '@/lib/use-translation';
import { getLocaleFromLanguage } from '@/lib/utils';
import { localizeVariantLabel } from '@/lib/variant-group-label';
import { giftUnitsOf } from '@/lib/gift-offer-text';
import { GiftNote } from '@/components/GiftNote';
import { useReturnRefundPreview } from '@/hooks/useReturnRefundPreview';

type Language = 'ru' | 'en' | 'lv';

const SERVER_ERROR_LABELS: Record<string, Record<Language, string>> = {
    item_not_in_order: {
        ru: 'Один из товаров не найден в заказе. Обновите страницу и попробуйте снова.',
        en: 'One of the items is not in the order. Reload the page and try again.',
        lv: 'Viena no precēm nav pasūtījumā. Pārlādējiet lapu un mēģiniet vēlreiz.',
    },
    quantity_exceeds_order: {
        ru: 'Количество превышает купленное в заказе с учётом уже поданных заявок.',
        en: 'The quantity exceeds what was bought in the order, earlier requests included.',
        lv: 'Daudzums pārsniedz pasūtījumā nopirkto, ieskaitot jau iesniegtos pieteikumus.',
    },
    invalid_reason: { ru: 'Некорректная причина возврата.', en: 'Invalid return reason.', lv: 'Nederīgs atgriešanas iemesls.' },
    order_not_found: { ru: 'Заказ не найден. Обновите страницу.', en: 'Order not found. Reload the page.', lv: 'Pasūtījums nav atrasts. Pārlādējiet lapu.' },
    forbidden: { ru: 'Этот заказ принадлежит другому аккаунту.', en: 'This order belongs to another account.', lv: 'Šis pasūtījums pieder citam kontam.' },
    unauthorized: { ru: 'Войдите в аккаунт, чтобы оформить возврат.', en: 'Sign in to request a return.', lv: 'Piesakieties kontā, lai pieteiktu atgriešanu.' },
};

function returnErrorMessage(error: string | undefined, language: Language): string {
    if (!error) {
        return {
            ru: 'Нет связи с сервером. Проверьте соединение и попробуйте ещё раз.',
            en: 'Could not reach the server. Check your connection and try again.',
            lv: 'Nav savienojuma ar serveri. Pārbaudiet savienojumu un mēģiniet vēlreiz.',
        }[language];
    }
    return SERVER_ERROR_LABELS[error]?.[language] ?? {
        ru: `Сервер отклонил заявку (${error}).`, en: `The server rejected the request (${error}).`, lv: `Serveris noraidīja pieteikumu (${error}).`,
    }[language];
}

type DraftLine = {
    selected: boolean;
    quantity: number;
};

export default function ReturnRequestDialog({
    order,
    open,
    onOpenChange,
}: {
    order: Order;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}): React.ReactElement {
    const { t, language } = useTranslation();
    const { showToast } = useToast();
    const addReturn = useReturnsStore((s) => s.addReturn);
    const locale = getLocaleFromLanguage(language);
    const [localReturnTimestamp] = useState(Date.now);

    const [lines, setLines] = useState<Record<string, DraftLine>>({});
    const [reason, setReason] = useState<ReturnReason | ''>('');
    const [comment, setComment] = useState('');
    const [submitting, setSubmitting] = useState(false);

    // Variants of one product are separate lines of the order.
    const orderLines = order.items.map((item, index) => ({ item, key: item.lineKey || `${item.id}:${index}` }));

    const toggleLine = (key: string, checked: boolean) => {
        setLines((prev) => ({
            ...prev,
            [key]: { selected: checked, quantity: prev[key]?.quantity ?? 1 },
        }));
    };

    const setQuantity = (key: string, max: number, next: number) => {
        const clamped = Math.min(max, Math.max(1, next));
        setLines((prev) => ({
            ...prev,
            [key]: { selected: prev[key]?.selected ?? true, quantity: clamped },
        }));
    };

    const selectedItems = orderLines.filter(({ key }) => lines[key]?.selected).map(({ item, key }) => ({
        productId: item.id,
        lineKey: item.lineKey,
        title: item.title,
        quantity: lines[key]?.quantity ?? 1,
        price: item.price,
        image: item.image,
    }));
    const canSubmit = selectedItems.length > 0 && reason !== '' && !submitting;

    // The server knows earlier returns and what the kept goods cost under the order's conditions.
    const refund = useReturnRefundPreview(open ? order.id : undefined, selectedItems);

    const handleSubmit = async () => {
        if (!canSubmit || !reason) return;
        setSubmitting(true);
        const result = await addReturn({
            // Temp id: replaced by the server-assigned one on success.
            id: `ret_local_${localReturnTimestamp}`,
            orderId: order.id,
            createdAt: new Date(),
            status: 'pending',
            reason,
            comment: comment.trim() || undefined,
            items: selectedItems,
            refundAmount: refund?.ok ? refund.refundAmount : 0,
            firstName: order.firstName,
            lastName: order.lastName,
            email: order.email,
            phone: order.phone,
        });
        setSubmitting(false);

        if (!result.ok) {
            showToast(returnErrorMessage(result.error, language), 'error');
            return;
        }

        showToast(t('returns.submitted', 'Заявка на возврат отправлена'), 'success');
        setLines({});
        setReason('');
        setComment('');
        onOpenChange(false);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t('returns.dialogTitle', 'Запрос возврата')}</DialogTitle>
                </DialogHeader>

                <div className="space-y-4">
                    <div>
                        <p className="mb-2 text-sm font-medium text-foreground">
                            {t('returns.pickItems', 'Выберите товары для возврата')}
                        </p>
                        <div className="space-y-2">
                            {orderLines.map(({ item, key }) => {
                                const line = lines[key];
                                return (
                                    <div
                                        key={key}
                                        className="flex items-center gap-3 rounded-lg border border-border p-3"
                                    >
                                        <Checkbox
                                            checked={line?.selected ?? false}
                                            onCheckedChange={(checked) => toggleLine(key, checked === true)}
                                            aria-label={item.title}
                                        />
                                        {item.image && (
                                            <Image
                                                src={item.image}
                                                alt={item.title}
                                                width={40}
                                                height={40}
                                                className="h-10 w-10 rounded object-cover"
                                            />
                                        )}
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate text-sm font-medium text-foreground">{item.title}</p>
                                            {item.variantLabel && (
                                                <p className="truncate text-xs text-muted-foreground">{localizeVariantLabel(item.variantLabel, language)}</p>
                                            )}
                                            <p className="text-xs text-muted-foreground">
                                                {formatEuro(item.price, locale)} · {t('returns.bought', 'куплено')}: {item.quantity}
                                            </p>
                                            <GiftNote gift={giftUnitsOf(item)} />
                                        </div>
                                        {line?.selected && item.quantity > 1 && (
                                            <div className="flex items-center gap-1">
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="icon"
                                                    className="h-8 w-8"
                                                    onClick={() => setQuantity(key, item.quantity, (line?.quantity ?? 1) - 1)}
                                                    aria-label={t('common.decrease', 'Уменьшить')}
                                                >
                                                    −
                                                </Button>
                                                <span className="w-6 text-center text-sm tabular-nums">{line?.quantity ?? 1}</span>
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="icon"
                                                    className="h-8 w-8"
                                                    onClick={() => setQuantity(key, item.quantity, (line?.quantity ?? 1) + 1)}
                                                    aria-label={t('common.increase', 'Увеличить')}
                                                >
                                                    +
                                                </Button>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <div>
                        <p className="mb-2 text-sm font-medium text-foreground">
                            {t('returns.reason', 'Причина возврата')}
                        </p>
                        <Select value={reason} onValueChange={(v) => setReason(v as ReturnReason)}>
                            <SelectTrigger className="w-full">
                                <SelectValue placeholder={t('returns.reasonPlaceholder', 'Выберите причину')} />
                            </SelectTrigger>
                            <SelectContent>
                                {(Object.entries(RETURN_REASON_LABELS) as Array<[ReturnReason, string]>).map(
                                    ([value, label]) => (
                                        <SelectItem key={value} value={value}>
                                            {label}
                                        </SelectItem>
                                    )
                                )}
                            </SelectContent>
                        </Select>
                    </div>

                    <div>
                        <p className="mb-2 text-sm font-medium text-foreground">
                            {t('returns.comment', 'Комментарий (необязательно)')}
                        </p>
                        <Textarea
                            value={comment}
                            onChange={(e) => setComment(e.target.value)}
                            placeholder={t('returns.commentPlaceholder', 'Опишите проблему подробнее...')}
                            rows={3}
                        />
                    </div>

                    {selectedItems.length > 0 && (
                        <div role="status" className="return-dialog__refund text-sm text-muted-foreground">
                            {refund && !refund.ok ? (
                                <p className="text-red-600 dark:text-red-400">{returnErrorMessage(refund.error, language)}</p>
                            ) : (
                                <p>
                                    {t('returns.refundPreview', 'Ориентировочная сумма возврата')}:{' '}
                                    <span className="font-semibold text-foreground">{refund ? formatEuro(refund.refundAmount, locale) : '…'}</span>
                                </p>
                            )}
                            {refund?.ok && (refund.blocked || refund.preliminary) ? (
                                <p className="mt-1 text-xs">{t(refund.blocked === 'order_not_paid' ? 'returns.refundNotPaidHint' : 'returns.refundPreliminaryHint')}</p>
                            ) : order.discount > 0 && <p className="mt-1 text-xs">{t('returns.refundPaidHint')}</p>}
                        </div>
                    )}

                    <div className="flex gap-2 pt-1">
                        <Button className="flex-1" disabled={!canSubmit} onClick={handleSubmit}>
                            {submitting
                                ? t('returns.submitting', 'Отправка...')
                                : t('returns.submit', 'Отправить заявку')}
                        </Button>
                        <Button variant="outline" onClick={() => onOpenChange(false)}>
                            {t('common.cancel', 'Отмена')}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
