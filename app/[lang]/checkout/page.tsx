'use client';
import React from 'react';
import { DeliveryLocationPicker } from '@/components/DeliveryLocationPicker';
import Script from 'next/script';
import Link from '@/components/LocalizedLink';
import { ClipboardCheck, Info } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Checkbox } from '@/components/ui/checkbox';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { stores } from '@/data/stores';
import { DeliveryMethod } from '@/lib/orders-store';
import { checkoutDeliveryMethodIds, DELIVERY_METHOD_LABEL_KEYS, requiresDeliveryLocation, isDeliveryAvailable, isDeliveryConfigured, calcDeliveryFee } from '@/lib/delivery';
import { TURNSTILE_SCRIPT_SRC } from '@/lib/use-turnstile';
import { CustomerDetailsSection } from './CheckoutFormSections';

const DELIVERY_OPTIONS = checkoutDeliveryMethodIds.map(id => ({ id, labelKey: DELIVERY_METHOD_LABEL_KEYS[id] }));

import { useCheckoutPage } from './useCheckoutPage';
import { CheckoutSummary } from './CheckoutSummary';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ORDER_CUSTOMER_COMMENT_MAX_LENGTH } from '@/lib/order-customer-comment';
export default function CheckoutPage(): React.ReactElement {
    const checkoutPage = useCheckoutPage();
    if (React.isValidElement(checkoutPage)) return checkoutPage;
    const checkoutState = checkoutPage as Exclude<
        ReturnType<typeof useCheckoutPage>,
        React.ReactElement
    >;
    const {
            t,
            shippingSettings,
            currentUser,
            formatCurrency,
            formData,
            setFormData,
            invoicePersonalCode,
            setInvoicePersonalCode,
            deliveryMethod,
            setDeliveryMethod,
            deliveryLocationId,
            setDeliveryLocationId,
            pickupStoreId,
            setPickupStoreId,
            cashLockAlert,
            setCashLockAlert,
            termsAccepted,
            setTermsAccepted,
            isSubmitting,
            errors,
            setErrors,
            turnstileEnabled,
            turnstileToken,
            setTurnstileContainer,
            renderTurnstile,
            cashUnavailable,
            handleChange,
            handleSubmit,
            placeOrder,
            changedTotal,
            setChangedTotal,
            subtotalAfterDiscount,
            wholesaleGuard,
          } = checkoutState;
    return (
        <main className="w-full px-4 py-8 text-foreground">
            <div className="mb-8 text-center">
                <div className="flex items-center justify-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand text-brand-foreground dark:bg-white dark:text-brand">
                        <ClipboardCheck className="h-7 w-7 stroke-[2.25]" aria-hidden="true" />
                    </div>
                    <h1 className="checkout__title text-xl font-bold leading-tight text-foreground sm:text-2xl">
                        {t('checkout.title')}
                    </h1>
                </div>
            </div>

            <div className="checkout__layout grid grid-cols-1 lg:grid-cols-2 gap-8">
                {/* Форма */}
                <form id="checkout-form" onSubmit={handleSubmit} className="space-y-6">
                    {turnstileEnabled && (
                        <Script
                            src={TURNSTILE_SCRIPT_SRC}
                            strategy="afterInteractive"
                            onLoad={renderTurnstile}
                        />
                    )}
                    <CustomerDetailsSection
                        formData={formData}
                        setFormData={setFormData}
                        errors={errors}
                        onChange={handleChange}
                        t={t}
                        showPrefillHint={!!currentUser}
                        deliveryMethod={deliveryMethod}
                    />
                    <section className="checkout__section rounded-lg border-2 border-primary/40 bg-primary/5 p-6 dark:border-primary/50 dark:bg-primary/10">
                        <label htmlFor="checkout-customer-comment" className="block text-lg font-bold text-foreground">
                            {t('checkout.customerComment.label')}
                        </label>
                        <p id="checkout-customer-comment-hint" className="mt-1 text-sm text-muted-foreground">
                            {t('checkout.customerComment.hint')}
                        </p>
                        <Textarea
                            id="checkout-customer-comment"
                            name="customerComment"
                            value={formData.customerComment}
                            onChange={(event) => setFormData((previous) => ({ ...previous, customerComment: event.target.value }))}
                            placeholder={t('checkout.customerComment.placeholder')}
                            maxLength={ORDER_CUSTOMER_COMMENT_MAX_LENGTH}
                            rows={4}
                            className="mt-3 min-h-28 resize-y border-primary/30 bg-card"
                            aria-describedby="checkout-customer-comment-hint checkout-customer-comment-counter"
                        />
                        <p id="checkout-customer-comment-counter" className="mt-1 text-right text-xs text-muted-foreground" aria-live="polite">
                            {formData.customerComment.length}/{ORDER_CUSTOMER_COMMENT_MAX_LENGTH}
                        </p>
                    </section>
                    {formData.customerType === 'individual' && (
                        <section className="checkout__section rounded-lg border-2 border-primary/30 bg-primary/5 p-6 dark:border-primary/40 dark:bg-primary/10">
                            <h2 className="mb-2 text-lg font-bold">{t('order.invoiceCodeTitle')}</h2>
                            <p id="checkout-invoice-code-hint" className="mb-3 text-sm text-muted-foreground">{t('order.invoiceCodeHint')}</p>
                            <label htmlFor="checkout-invoice-code" className="mb-1 block text-sm font-medium">{t('order.invoiceCodePlaceholder')}</label>
                            <Input id="checkout-invoice-code" className="border-primary/30 bg-card" value={invoicePersonalCode} onChange={(event) => setInvoicePersonalCode(event.target.value)} autoComplete="off" maxLength={64} aria-describedby="checkout-invoice-code-hint" />
                        </section>
                    )}
                    {/* Delivery options */}
                    <div className="checkout__section bg-card rounded-lg border border-border p-6">
                        <div className="flex items-baseline justify-between gap-3 mb-4 flex-wrap">
                            <h2 className="checkout__section-title font-bold text-lg">
                                {t('checkout.delivery.method')}
                            </h2>
                            <Link
                                href="/delivery"
                                target="_blank"
                                className="checkout__section-info text-sm text-primary underline hover:no-underline"
                            >
                                {t('checkout.delivery.moreInfo')}
                            </Link>
                        </div>
                        {shippingSettings.shippingError && <p role="alert">{t('checkout.shippingLoadFailed', 'Could not load delivery settings. Reload the page.')}</p>}
                        <RadioGroup
                            value={deliveryMethod}
                            onValueChange={(value) => {
                                const method = value as DeliveryMethod;
                                if (method !== 'pickup' && formData.paymentMethod === 'cash') {
                                    setCashLockAlert(true);
                                    return;
                                }
                                setDeliveryMethod(method);
                                setCashLockAlert(false);
                            }}
                            className="space-y-3"
                        >
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                {DELIVERY_OPTIONS.filter(option => isDeliveryConfigured(option.id, formData.country ?? 'LV', shippingSettings)).map((option) => (
                                    <label
                                        key={option.id}
                                        className="flex items-center p-3 border rounded cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800 border-border"
                                        htmlFor={`delivery-${option.id}`}
                                    >
                                        <RadioGroupItem
                                            id={`delivery-${option.id}`}
                                            value={option.id}
                                            className="mr-3"
                                        />
                                        <div className="flex-1">
                                            <div className="font-medium">{t(option.labelKey)}</div>
                                            <div className="text-sm text-muted-foreground">
                                                {calcDeliveryFee(
                                                    option.id,
                                                    subtotalAfterDiscount, formData.country, shippingSettings
                                                ) === 0
                                                    ? t('checkout.delivery.free')
                                                    : formatCurrency(
                                                          calcDeliveryFee(
                                                              option.id,
                                                              subtotalAfterDiscount, formData.country, shippingSettings
                                                          )
                                                      )}
                                            </div>
                                        </div>
                                    </label>
                                ))}
                            </div>
                            {requiresDeliveryLocation(deliveryMethod) && <DeliveryLocationPicker key={deliveryMethod + ':' + (formData.country ?? 'LV')} method={deliveryMethod} country={formData.country ?? 'LV'} value={deliveryLocationId} onChange={setDeliveryLocationId} />}
                            {errors.deliveryLocationId && <p role="alert" className="text-sm text-red-600">{errors.deliveryLocationId}</p>}
                            {deliveryMethod === 'courier_riga'
                                && isDeliveryConfigured('courier_riga', formData.country ?? 'LV', shippingSettings)
                                && !isDeliveryAvailable('courier_riga', formData.country ?? 'LV', shippingSettings, { city: formData.city }) && (
                                <p role="status" className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-800 dark:text-amber-200">
                                    {t('checkout.delivery.courierRigaArea', 'Courier in Riga delivers only to:')} {shippingSettings.delivery.courier_riga.serviceAreaCities.join(', ')}. {t('checkout.delivery.courierRigaChooseOther', 'Enter one of these cities or choose another delivery method.')}
                                </p>
                            )}
                            {deliveryMethod === 'pickup' && (
                                <div className="checkout__pickup-store">
                                    <label
                                        className="block text-sm font-medium mb-1 text-foreground"
                                        htmlFor="pickup-store"
                                    >
                                        {t('checkout.pickup.chooseStore')}{' '}
                                        <span className="text-red-600">*</span>
                                    </label>
                                    <Select
                                        value={pickupStoreId || undefined}
                                        onValueChange={(value) => {
                                            if (value !== 'riga-office' && formData.paymentMethod === 'cash') {
                                                setCashLockAlert(true);
                                                return;
                                            }
                                            setPickupStoreId(value);
                                            setCashLockAlert(false);
                                            if (errors.pickupStore) {
                                                setErrors((prev) => {
                                                    const newErrors = { ...prev };
                                                    delete newErrors.pickupStore;
                                                    return newErrors;
                                                });
                                            }
                                        }}
                                    >
                                        <SelectTrigger
                                            id="pickup-store"
                                            className={`w-full rounded border bg-card px-3 py-2 text-sm ${
                                                errors.pickupStore
                                                    ? 'border-red-500'
                                                    : 'border-border'
                                            }`}
                                            aria-invalid={!!errors.pickupStore}
                                        >
                                            <SelectValue
                                                placeholder={t(
                                                    'checkout.pickup.storePlaceholder'
                                                )}
                                            />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {stores.map((store) => (
                                                <SelectItem
                                                        key={store.id}
                                                        value={store.id}
                                                    >
                                                        {t(`stores.${store.id}.name`)} — {store.address.lv}
                                                    </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    {errors.pickupStore && (
                                        <p className="text-red-600 text-xs mt-1">
                                            {errors.pickupStore}
                                        </p>
                                    )}
                                    {cashLockAlert && formData.paymentMethod === 'cash' && (
                                        <p className="mt-2 flex items-start gap-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-800 dark:text-amber-200">
                                            <Info className="w-4 h-4 shrink-0 mt-0.5" />
                                            {t('checkout.payment.cashDeliveryAlert')}
                                        </p>
                                    )}
                                </div>
                            )}
                        </RadioGroup>
                    </div>

                    <div className="checkout__section bg-card rounded-lg border border-border p-6">
                        <div className="flex items-baseline justify-between gap-3 mb-4 flex-wrap">
                            <h2 className="checkout__section-title font-bold text-lg">
                                {t('checkout.payment.title')}
                            </h2>
                            <Link
                                href="/payment"
                                target="_blank"
                                className="checkout__section-info text-sm text-primary underline hover:no-underline"
                            >
                                {t('checkout.payment.moreInfo')}
                            </Link>
                        </div>
                        <RadioGroup
                            value={formData.paymentMethod}
                            onValueChange={(value) => {
                                setFormData((prev) => ({ ...prev, paymentMethod: value }));
                                if (value === 'cash' && cashUnavailable) {
                                    setDeliveryMethod('pickup');
                                    setPickupStoreId('riga-office');
                                }
                                if (value !== 'cash') setCashLockAlert(false);
                            }}
                            className="space-y-3"
                        >
                            <div className={`grid grid-cols-1 gap-3 ${shippingSettings.payseraCheckoutEnabled ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
                                {(['bank', 'cash', 'paysera'] as const)
                                    .filter((method) => method !== 'paysera' || shippingSettings.payseraCheckoutEnabled)
                                    .map((method) => (
                                    <label
                                        key={method}
                                        className="flex items-center p-3 border rounded border-border cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
                                        htmlFor={`payment-${method}`}
                                    >
                                        <RadioGroupItem
                                            id={`payment-${method}`}
                                            value={method}
                                            className="mr-3"
                                        />
                                        <div className="flex-1">
                                            <div className="font-medium">
                                                {t(`checkout.payment.${method}`)}
                                            </div>
                                            <div className="checkout__payment-hint text-sm text-muted-foreground">
                                                {t(`checkout.payment.${method}Hint`)}
                                            </div>
                                        </div>
                                    </label>
                                ))}
                            </div>
                            <p className="flex items-start gap-2 rounded-lg border border-primary/10 bg-primary/5 dark:border-primary/40 dark:bg-primary/15 p-3 text-sm text-muted-foreground">
                                <Info className="w-4 h-4 shrink-0 mt-0.5 text-primary/80" />
                                <span>
                                    <strong className="font-semibold text-foreground">
                                        {t('checkout.payment.cash')}
                                    </strong>
                                    {t('checkout.payment.cashNoteSuffix')}
                                </span>
                            </p>
                        </RadioGroup>
                    </div>

                </form>

                <CheckoutSummary state={checkoutState}>
                    {turnstileEnabled && <div ref={setTurnstileContainer} />}
                    <div className="space-y-2">
                    {/* Согласие размещено рядом с финальными действиями формы. */}
                    <div className="checkout__terms rounded-lg bg-card px-1 py-1">
                        <div className="flex items-start gap-2">
                            <Checkbox
                                id="checkout-terms"
                                checked={termsAccepted}
                                onCheckedChange={(checked) => {
                                    setTermsAccepted(checked);
                                    if (checked && errors.terms) {
                                        setErrors((prev) => {
                                            const newErrors = { ...prev };
                                            delete newErrors.terms;
                                            return newErrors;
                                        });
                                    }
                                }}
                                aria-required="true"
                                aria-invalid={!!errors.terms}
                                className="mt-0.5"
                            />
                            <label htmlFor="checkout-terms" className="checkout__terms-label cursor-pointer text-sm text-gray-700 dark:text-gray-300">
                                {t('checkout.terms.prefix')}{' '}
                                <Link href="/terms" target="_blank" className="text-primary underline hover:no-underline">
                                    {t('checkout.terms.link')}
                                </Link>
                                {t('checkout.terms.suffix')}
                            </label>
                        </div>
                        {errors.terms && <p className="mt-1 text-xs text-red-600">{errors.terms}</p>}
                    </div>
                    <div className="flex gap-3">
                        <Button
                            type="submit"
                            form="checkout-form"
                            className="flex-1"
                            disabled={
                                !shippingSettings.shippingReady || !isDeliveryAvailable(deliveryMethod, formData.country ?? 'LV', shippingSettings, { city: formData.city }) ||
                                !wholesaleGuard.isMinimumReached ||
                                isSubmitting || checkoutState.campaignOffer.evaluationStatus === 'pending' ||
                                (turnstileEnabled && !turnstileToken)
                            }
                        >
                            {t('checkout.submit')}
                        </Button>
                        <Link href="/cart">
                            <Button type="button" variant="outline">
                                {t('checkout.backToCart')}
                            </Button>
                        </Link>
                    </div>
                    </div>
                </CheckoutSummary>
            </div>
            <Dialog open={changedTotal !== null} onOpenChange={(open) => { if (!open) setChangedTotal(null); }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t('checkout.totalChanged.title')}</DialogTitle>
                        <DialogDescription>{t('checkout.totalChanged.description')}</DialogDescription>
                    </DialogHeader>
                    {changedTotal && (
                        <p className="checkout__changed-total text-lg font-bold text-foreground">
                            <s className="mr-2 text-base font-normal text-muted-foreground">{formatCurrency(changedTotal.shown)}</s>
                            {formatCurrency(changedTotal.current)}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => setChangedTotal(null)}>
                            {t('checkout.totalChanged.back')}
                        </Button>
                        <Button
                            type="button"
                            disabled={isSubmitting || (turnstileEnabled && !turnstileToken)}
                            onClick={() => { if (changedTotal) void placeOrder(changedTotal.current); }}
                        >
                            {t('checkout.totalChanged.confirm')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </main>
    );
}
