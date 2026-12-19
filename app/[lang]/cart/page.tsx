'use client';
import React from 'react';
import Image from 'next/image';
import Link from '@/components/LocalizedLink';
import { useRouter } from 'next/navigation';
import { cartLimitTranslationParams, useCart } from '@/lib/cart-store';
import { isBoundedCart } from '@/lib/cart-limits';
import { useAdminStore } from '@/lib/admin-store';
import { getCartDrawerSummary } from '@/lib/cart-drawer-summary';
import { useCartSelection, isLineSelected } from '@/lib/cart-selection-store';
import { extractVat } from '@/lib/tax';
import { Button } from '@/components/ui/button';
import BenefitsList from '@/components/BenefitsList';
import { Checkbox } from '@/components/ui/checkbox';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { useTranslation } from '@/lib/use-translation';
import { formatEuro, getLocaleFromLanguage } from '@/lib/utils';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import WholesaleMinimumAlert from '@/components/WholesaleMinimumAlert';
import CheckoutGuardButton from '@/components/CheckoutGuardButton';
import { SaveAsTemplateDialog } from '@/components/SaveAsTemplateDialog';
import { useToast } from '@/lib/toast-context';
import { canPlaceOrders, getCurrentUser } from '@/lib/auth';
import { BookmarkPlus } from 'lucide-react';
import {
    calculatePrice,
    getMinimumOrderQuantity,
    getWholesaleOrderGuard,
} from '@/lib/customer-segmentation';
import { pointsToEuros } from '@/lib/bonus-program';
import AnimatedPrice from '@/components/AnimatedPrice';
import { getLocalizedCartItemTitle, getLocalizedCartLineName } from '@/lib/cart-localization';
import { useCartCampaignOffer } from '@/hooks/useCartCampaignOffer';
import { GiftHints, GiftNote } from '@/components/GiftNote';
import { VariantLabel } from '@/components/VariantLabel';
import { giftLine } from '@/lib/gift-offer-text';
import { useRemoveUnsellableCartItems } from '@/hooks/useRemoveUnsellableCartItems';

export default function CartPage(): React.ReactElement {
    const { t, language } = useTranslation();
    const { showToast } = useToast();
    const router = useRouter();
    const { items, removeItem, updateQuantity, clearCart } = useCart();
    const deselectedLineKeys = useCartSelection((s) => s.deselectedLineKeys);
    const { toggle: toggleSelected, selectAll, unselectAll } = useCartSelection();
    const [templateOpen, setTemplateOpen] = React.useState(false);
    const locale = getLocaleFromLanguage(language);
    const formatCurrency = (value: number): string => formatEuro(value, locale);
    const [currentUser, setCurrentUser] = React.useState(() => {
        if (typeof window === 'undefined') return null;
        return getCurrentUser();
    });
    React.useEffect(() => {
        queueMicrotask(() => setCurrentUser(getCurrentUser()));
    }, []);
    const bonusProgram = useAdminStore((s) => s.bonusProgram);
    const isCheckoutAllowedForRole = canPlaceOrders(currentUser);
    const selectedItems = items.filter((item) => isLineSelected(deselectedLineKeys, item.lineKey));
    const campaignOffer = useCartCampaignOffer(selectedItems);
    // Lines stored in the browser may belong to products that are no longer sold (no ERP
    // B2B price, deactivated): drop them so their stale price is not shown.
    useRemoveUnsellableCartItems(items, removeItem, () => showToast(t('cart.notForSaleRemoved'), 'info'));

    const handleDecrease = (lineKey: string, quantity: number, minQuantity: number): void => {
        if (quantity <= minQuantity) {
            return;
        }
        updateQuantity(lineKey, quantity - 1);
    };

    if (items.length === 0) {
        return (
            <main className="w-full px-4 py-12 text-foreground">
                <h1 className="cart__title text-3xl font-bold mb-8 text-foreground">
                    {t('cart.title')}
                </h1>
                <div className="text-center py-12">
                    <p className="text-muted-foreground mb-4">{t('cart.empty')}</p>
                    <Link href="/catalog">
                        <Button>{t('cart.goToCatalog')}</Button>
                    </Link>
                    {currentUser && (
                        <div className="cart__templates-empty mt-4">
                            <button
                                onClick={() => router.push('/account/templates')}
                                className="inline-flex items-center gap-1 text-sm text-primary hover:underline dark:text-primary transition-colors"
                            >
                                <BookmarkPlus className="w-3.5 h-3.5" />
                                {t('templates.useSavedTemplates')}
                            </button>
                        </div>
                    )}
                </div>

            </main>
        );
    }

    const selectedItemIds = selectedItems.map((item) => item.lineKey);
    const subtotal = selectedItems.reduce(
        (sum, item) => sum + calculatePrice(item, item.quantity) * item.quantity,
        0
    );
    // Catalog prices already include VAT — taxAmount is informational, not added to the total.
    const discount = Math.min(subtotal, campaignOffer.discount);
    const subtotalAfterDiscount = subtotal - discount;
    const taxAmount = extractVat(subtotalAfterDiscount);
    const grandTotal = subtotalAfterDiscount;
    const wholesaleGuard = getWholesaleOrderGuard(subtotal);
    const { bonusToEarn } = getCartDrawerSummary(items, deselectedLineKeys, discount, bonusProgram);
    const userBonusBalance = currentUser?.bonusPoints ?? 0;
    const selectedIdsParam = selectedItemIds.join(',');
    const checkoutHref =
        selectedItemIds.length > 0
            ? `/checkout?items=${encodeURIComponent(selectedIdsParam)}`
            : '/checkout';

    return (
        <main className="cart cart--page w-full px-4 py-8 text-foreground">
            <h1 className="cart__title cart__title--main text-3xl font-bold mb-8 text-foreground">
                {t('cart.title')} ({items.length})
            </h1>
            <div className="cart__select-bar mb-4 flex flex-wrap items-center gap-4 rounded-lg border border-border bg-card p-3 text-sm">
                <span className="cart__select-label text-gray-700 dark:text-gray-300">
                    {t('cart.selectedForCheckout')}:{' '}
                    <span className="cart__select-count font-semibold">
                        {selectedItemIds.length}
                    </span>
                </span>
                <button
                    type="button"
                    onClick={selectAll}
                    className="cart__select-all text-primary hover:underline"
                >
                    {t('cart.selectAll')}
                </button>
                <button
                    type="button"
                    onClick={() => {
                        unselectAll(items.map((item) => item.lineKey));
                    }}
                    className="cart__unselect-all text-primary hover:underline"
                >
                    {t('cart.unselectAll')}
                </button>
                <ConfirmActionDialog
                    title={t('confirm.title')}
                    description={t('confirm.clearCart')}
                    confirmLabel={t('cart.clear')}
                    cancelLabel={t('common.cancel')}
                    onConfirm={() => {
                        clearCart();
                        showToast(t('toast.cartCleared'), 'info');
                    }}
                    trigger={
                        <button type="button" className="cart__clear-btn text-red-500 hover:underline">
                            {t('cart.clear')}
                        </button>
                    }
                />
            </div>

            <div className="cart__layout grid grid-cols-1 lg:grid-cols-3 gap-8">
                {/* Товары */}
                <div className="cart__items lg:col-span-2">
                    <div className="cart__item-list space-y-4">
                        {items.map((item) => {
                            const minQuantity = getMinimumOrderQuantity(item);
                            const unitPrice = calculatePrice(item, item.quantity);
                            const localizedTitle = getLocalizedCartItemTitle(item, language, t);
                            const lineName = getLocalizedCartLineName(item, language, t);
                            const offerIndex = selectedItemIds.indexOf(item.lineKey);
                            const isSelected = offerIndex >= 0;
                            return (
                                <div
                                    key={item.lineKey}
                                    className="cart__item p-4 bg-card rounded-lg border border-border flex flex-col sm:flex-row gap-4"
                                >
                                    <div className="flex gap-4 min-w-0">
                                        <div className="cart__item-checkbox pt-1">
                                            <TooltipProvider>
                                                <Tooltip>
                                                    {/* Не asChild на самом Checkbox: Tooltip.Trigger перетирает
                                                        его data-state и ломает стили checked-состояния. */}
                                                    <TooltipTrigger asChild>
                                                        <span className="inline-flex">
                                                            <Checkbox
                                                                checked={isSelected}
                                                                onCheckedChange={() => toggleSelected(item.lineKey)}
                                                                className="select-none"
                                                                aria-label={`${t(
                                                                    'cart.selectForCheckout'
                                                                )}: ${lineName}`}
                                                            />
                                                        </span>
                                                    </TooltipTrigger>
                                                    <TooltipContent side="top">
                                                        {t(
                                                            isSelected
                                                                ? 'cart.excludeFromCheckout'
                                                                : 'cart.includeInCheckout'
                                                        )}
                                                    </TooltipContent>
                                                </Tooltip>
                                            </TooltipProvider>
                                        </div>

                                        <div className="cart__item-image product-image-surface w-24 h-24 flex-shrink-0 rounded-lg overflow-hidden relative">
                                            <Image
                                                src={item.image || '/placeholder.png'}
                                                alt={localizedTitle}
                                                fill
                                                sizes="96px"
                                                className="object-contain p-1"
                                            />
                                        </div>

                                        <div className="cart__item-info flex-1 min-w-0">
                                            <Link
                                                href={`/product/${item.id}`}
                                                className="cart__item-title font-medium hover:text-primary"
                                            >
                                                {localizedTitle}
                                            </Link>
                                            <VariantLabel label={item.variantLabel} />
                                            <div className="cart__item-brand text-sm text-muted-foreground mt-1">
                                                {item.brand}
                                            </div>
                                            <div className="cart__item-unitprice text-primary font-bold mt-2">
                                                {formatCurrency(unitPrice)}
                                            </div>
                                            {isSelected && (
                                                <>
                                                    <GiftNote gift={giftLine(campaignOffer, offerIndex)} />
                                                    <GiftHints hints={campaignOffer.giftHints?.filter((hint) => hint.index === offerIndex)} />
                                                </>
                                            )}
                                        </div>
                                    </div>

                                    <div className="cart__item-controls flex flex-row sm:flex-col items-center sm:items-end justify-between gap-2">
                                        <TooltipProvider>
                                            <Tooltip>
                                                <TooltipTrigger asChild>
                                                    <span className="inline-flex">
                                                        <ConfirmActionDialog
                                                            title={t('confirm.title')}
                                                            description={t('confirm.removeCartItem')}
                                                            confirmLabel={t('cart.remove')}
                                                            cancelLabel={t('common.cancel')}
                                                            onConfirm={() => {
                                                                removeItem(item.lineKey);
                                                                showToast(t('toast.removedFromCart'), 'info');
                                                            }}
                                                            trigger={
                                                                <button className="cart__item-remove text-red-600 text-sm">
                                                                    {t('cart.remove')}
                                                                </button>
                                                            }
                                                        />
                                                    </span>
                                                </TooltipTrigger>
                                                <TooltipContent side="top">
                                                    {t('cart.removeFromCart')}
                                                </TooltipContent>
                                            </Tooltip>
                                        </TooltipProvider>

                                        <div className="cart__item-qty flex items-center border border-border rounded">
                                            <button
                                                onClick={() =>
                                                    handleDecrease(
                                                        item.lineKey,
                                                        item.quantity,
                                                        minQuantity
                                                    )
                                                }
                                                className="cart__item-qty-btn w-11 h-11 flex items-center justify-center"
                                            >
                                                −
                                            </button>
                                            <span className="cart__item-qty-value px-3 py-1 min-w-[2rem] text-center">
                                                {item.quantity}
                                            </span>
                                            <button
                                                onClick={() =>
                                                    updateQuantity(item.lineKey, item.quantity + 1)
                                                }
                                                className="cart__item-qty-btn w-11 h-11 flex items-center justify-center"
                                            >
                                                +
                                            </button>
                                        </div>

                                        {minQuantity > 1 && (
                                            <div className="cart__item-minqty text-xs text-muted-foreground mt-1">
                                                {t('common.min')} {minQuantity} {t('product.pcs')}
                                            </div>
                                        )}

                                        <div className="cart__item-total font-bold">
                                            {formatCurrency(unitPrice * item.quantity)}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* Сумма */}
                <aside className="cart__summary sticky top-20 h-fit">
                    <div className="cart__summary-inner bg-card rounded-lg border border-border p-6">
                        <h2 className="cart__summary-title font-bold text-lg mb-4 text-foreground">
                            {t('cart.total')}
                        </h2>

                        {!wholesaleGuard.isMinimumReached && selectedItemIds.length > 0 && (
                            <WholesaleMinimumAlert
                                className="cart__summary-wholesale-alert mb-4 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/30 p-3 text-sm text-amber-800 dark:text-amber-200"
                                minOrderAmount={wholesaleGuard.minOrderAmount}
                                shortage={wholesaleGuard.shortage}
                                formatCurrency={formatCurrency}
                            />
                        )}

                        {!isBoundedCart(items) ? (
                            <p role="alert" className="text-sm text-destructive">{t('cart.limitExceeded', undefined, cartLimitTranslationParams)}</p>
                        ) : currentUser && campaignOffer.evaluationStatus === 'failed' && (
                            <p role="alert" className="text-sm text-destructive">{t('checkout.errors.campaignEvaluation')}</p>
                        )}
                        <div className="cart__summary-gift mb-4 empty:hidden">
                            <GiftHints hints={campaignOffer.giftHints?.filter((hint) => hint.index === undefined)} />
                        </div>

                        <div className="cart__summary-breakdown space-y-3 text-sm border-b border-border pb-4 text-gray-700 dark:text-gray-300">
                            {discount > 0 && (
                                <div className="cart__summary-row flex justify-between text-green-600">
                                    <span>{t('checkout.summary.discount')} {campaignOffer.campaignName && `(${campaignOffer.campaignName})`}</span>
                                    <span>−{formatCurrency(discount)}</span>
                                </div>
                            )}
                            <div className="cart__summary-row flex justify-between">
                                <span>{t('checkout.summary.items')}</span>
                                <span className="cart__summary-value font-medium text-foreground">
                                    {formatCurrency(subtotal)}
                                </span>
                            </div>
                            <div className="cart__summary-row flex justify-between">
                                <span>{t('checkout.summary.tax')}</span>
                                <span className="cart__summary-value font-medium text-foreground">
                                    {formatCurrency(taxAmount)}
                                </span>
                            </div>
                            <div className="cart__summary-row flex justify-between">
                                <span>{t('cart.shipping')}</span>
                                <span className="cart__summary-value font-medium text-foreground">
                                    {t('cart.deliveryAtCheckout')}
                                </span>
                            </div>
                        </div>

                        <div className="cart__summary-total mt-4 text-lg font-bold flex justify-between">
                            <span>{t('cart.totalToPay')}:</span>
                            <span className="cart__summary-total-value text-primary">
                                <AnimatedPrice value={grandTotal} format={formatCurrency} />
                            </span>
                        </div>

                        {/* Бонусы */}
                        {currentUser && (
                            <div className="cart__bonus mt-4 rounded-md border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30 px-3 py-2 text-sm space-y-1">
                                <div className="flex justify-between text-amber-800 dark:text-amber-300">
                                    <span>{t('account.bonus.balance')}</span>
                                    <span className="font-semibold">
                                        {userBonusBalance} {t('cart.bonus.unit')}
                                        <span className="ml-1 font-normal text-amber-700/80 dark:text-amber-400/80">
                                            ({formatCurrency(pointsToEuros(userBonusBalance))})
                                        </span>
                                    </span>
                                </div>
                                <div className="flex justify-between text-amber-700 dark:text-amber-400">
                                    <span>{t('checkout.bonus.willEarn')}</span>
                                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                        +{bonusToEarn} {t('cart.bonus.unit')}
                                        {bonusToEarn > 0 && (
                                            <span className="ml-1 font-normal text-amber-700/80 dark:text-amber-400/80">
                                                (−{formatEuro(pointsToEuros(bonusToEarn), getLocaleFromLanguage(language))})
                                            </span>
                                        )}
                                    </span>
                                </div>
                            </div>
                        )}

                        {/* Бенефиты */}
                        <div className="cart__benefits mt-6">
                            <BenefitsList compact only={['b1', 'b3', 'b6']} />
                        </div>

                        {selectedItemIds.length === 0 && (
                            <p className="cart__summary-warning mt-3 text-xs text-red-600">
                                {t('cart.selectAtLeastOne')}
                            </p>
                        )}

                        {!isCheckoutAllowedForRole && (
                            <p className="cart__summary-warning mt-3 text-xs text-amber-700 dark:text-amber-200">
                                Для роли менеджера оформление заказа недоступно. Используйте аккаунт
                                покупателя или администратора компании.
                            </p>
                        )}

                        <CheckoutGuardButton
                            canCheckout={
                                wholesaleGuard.isMinimumReached &&
                                selectedItemIds.length > 0 &&
                                isCheckoutAllowedForRole
                            }
                            className="cart__checkout-btn w-full mt-6"
                            label={t('cart.checkout')}
                            href={checkoutHref}
                        />

                        <Link href="/catalog">
                            <Button variant="outline" className="cart__continue-btn w-full mt-3">
                                {t('cart.continue')}
                            </Button>
                        </Link>

                        {currentUser && (
                            <div className="cart__templates mt-4 flex items-center justify-between text-xs border-t border-gray-100 dark:border-gray-800 pt-3">
                                <button
                                    onClick={() => setTemplateOpen(true)}
                                    className="flex items-center gap-1 text-primary hover:text-primary dark:text-primary transition-colors"
                                >
                                    <BookmarkPlus className="w-3.5 h-3.5" />
                                    {t('templates.saveAsTemplate')}
                                </button>
                                <button
                                    onClick={() => router.push('/account/templates')}
                                    className="text-gray-500 hover:text-primary dark:text-gray-400 dark:hover:text-primary/80 transition-colors"
                                >
                                    {t('templates.useSavedTemplates')}
                                </button>
                            </div>
                        )}

                        <SaveAsTemplateDialog
                            open={templateOpen}
                            onOpenChange={setTemplateOpen}
                            items={items}
                            defaultName=""
                        />
                    </div>
                </aside>
            </div>
        </main>
    );
}
