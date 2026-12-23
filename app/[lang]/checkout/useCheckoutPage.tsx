'use client';
import { checkoutDeliveryMethodIds, isDeliveryAvailable, isDeliveryConfigured } from '@/lib/delivery';
import { useShippingSettings } from '@/lib/use-shipping-settings';

import React, { useRef, useState } from 'react';
import {
    EmptyCartView,
    NoSelectedItemsView,
    CheckoutSuccessView,
    CheckoutRoleBlockedView,
} from './CheckoutStatusViews';
import { useSearchParams } from 'next/navigation';
import { useCart } from '@/lib/cart-store';
import { useOrders, DeliveryMethod } from '@/lib/orders-store';
import { useAdminStore } from '@/lib/admin-store';
import { useTranslation } from '@/lib/use-translation';
import { formatEuro, getLocaleFromLanguage } from '@/lib/utils';
import { useToast } from '@/lib/toast-context';
import { canPlaceOrders, getCurrentUser, syncBonusBalanceFromServer } from '@/lib/auth';
import { calculatePrice, getWholesaleOrderGuard } from '@/lib/customer-segmentation';
import { useInvoicesStore } from '@/lib/invoices-store';
import { logAuditAction } from '@/lib/audit-log-store';
import { useCompanyStore } from '@/lib/company-store';
import { burstConfetti } from '@/lib/confetti';
import { useTurnstile } from '@/lib/use-turnstile';
import { useSavedAddresses, hydrateSavedAddressesFromServer } from '@/lib/saved-addresses-store';
import {
    pickPrefillAddress,
    buildSaveBackAddress,
    buildPrefillFallback,
    buildCheckoutProfileFallback,
    buildLastOrderFallback,
    mergeEmptyCheckoutFields,
} from '@/lib/checkout-address-prefill';
import { type CheckoutFormData } from './CheckoutFormSections';
import { validateCheckoutForm } from './checkout-validation';
import { buildVariantKey } from '@/lib/product-variants';
import { createCheckoutOrder, checkoutOrderFailureMessage } from './checkout-order-api';
import { calculateCheckoutTotals } from './checkout-totals';
import { validatePromoCode } from './checkout-promo-api';
import { useCartCampaignOffer } from '@/hooks/useCartCampaignOffer';
import { GA4_READY_EVENT, trackBeginCheckout } from '@/lib/analytics';
import { getLocalizedCartItemTitle } from '@/lib/cart-localization';

function useCheckoutPageState() {
    const { t, language } = useTranslation();
    const shippingSettings = useShippingSettings();
    const { showToast } = useToast();
    const searchParams = useSearchParams();
    const { items, removeItem, updateQuantity } = useCart();
    const { addOrder } = useOrders();
    const { bonusProgram } = useAdminStore();
    const currentUser = getCurrentUser();
    const isCheckoutAllowedForRole = canPlaceOrders(currentUser);
    const { getCompany, syncFromDb } = useCompanyStore();
    const { getByEmail, upsertForEmail, replaceForEmail } = useSavedAddresses();

    React.useEffect(() => {
        void syncFromDb();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const locale = getLocaleFromLanguage(language);
    const formatCurrency = (value: number): string => formatEuro(value, locale);
    const company = currentUser?.companyId ? getCompany(currentUser.companyId) : undefined;
    const [invoicePersonalCode, setInvoicePersonalCode] = useState('');
    const [formData, setFormData] = useState<CheckoutFormData>(() => ({
        customerType: 'individual',
        companyName: '',
        regNumber: '',
        vatNumber: '',
        legalAddress: '',
        bankName: '',
        iban: '',
        firstName: searchParams.get('firstName') ?? '',
        lastName: searchParams.get('lastName') ?? '',
        email: searchParams.get('email') ?? '',
        phone: searchParams.get('phone') ?? '',
        customerComment: '',
        address: searchParams.get('address') ?? '',
        city: searchParams.get('city') ?? '',
        country: 'LV',
        postalCode: searchParams.get('postalCode') ?? '',
        paymentMethod: 'bank',
    }));

    // Fields the customer has edited. Together with the focused field they are never prefilled:
    // profile data arrives asynchronously and must not merge with what the customer is typing.
    const editedFields = React.useRef(new Set<string>());

    // Prefill from the user's saved address / profile, but never clobber a field
    // that's already filled (e.g. from a "Use this address" query-param link above).
    React.useEffect(() => {
        if (!currentUser?.email || !currentUser?.id) return;
        let cancelled = false;
        void Promise.all([
            hydrateSavedAddressesFromServer(currentUser.email, replaceForEmail),
            fetch('/api/orders/my').then(async (response) => response.ok ? (await response.json() as { orders?: Array<Record<string, unknown>> }).orders?.[0] : undefined).catch(() => undefined),
        ]).then(([, lastOrder]) => {
            if (cancelled) return;
            const saved = pickPrefillAddress(getByEmail(currentUser.email), currentUser.id);
            const hasExplicitAddress = !!searchParams.get('address');
            const savedFallback = buildPrefillFallback(currentUser, saved, hasExplicitAddress);
            const profileFallback = buildCheckoutProfileFallback(currentUser);
            const protectedFields = new Set(editedFields.current);
            const focused = document.activeElement;
            if (focused instanceof HTMLInputElement && focused.name) protectedFields.add(focused.name);
            if (focused instanceof Element && focused.closest('.phone-input')) protectedFields.add('phone');
            setFormData((previous) => {
                let next = mergeEmptyCheckoutFields<CheckoutFormData>(previous, profileFallback, protectedFields);
                next = mergeEmptyCheckoutFields<CheckoutFormData>(next, savedFallback, protectedFields);
                next = mergeEmptyCheckoutFields<CheckoutFormData>(next, buildLastOrderFallback(lastOrder), protectedFields);
                return next;
            });
        });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentUser?.id, currentUser?.email]);
    const [selectedDeliveryMethod, setDeliveryMethodState] = useState<DeliveryMethod>(() => {
        const method = searchParams.get('delivery');
        // Old links used the pre-split `courier`; the shop's only own courier is now Riga-only.
        if (method === 'courier' || method === 'courier_latvia') return 'courier_riga';
        return (checkoutDeliveryMethodIds as readonly (string | null)[]).includes(method)
            ? method as DeliveryMethod
            : 'courier_riga';
    });
    const [selectedDeliveryLocationId, setSelectedDeliveryLocationId] = useState('');
    const setDeliveryMethod = (method: DeliveryMethod): void => {
        setDeliveryMethodState(method);
        setSelectedDeliveryLocationId('');
    };
    // If the selected method is not offered (e.g. Riga courier before its area is approved),
    // use the first method that is, instead of leaving nothing selected. Derived, not stored,
    // so a locker chosen for another method never leaks into the fallback.
    const deliveryCountry = formData.country ?? 'LV';
    const deliveryMethod: DeliveryMethod = !shippingSettings.shippingReady || isDeliveryConfigured(selectedDeliveryMethod, deliveryCountry, shippingSettings)
        ? selectedDeliveryMethod
        : checkoutDeliveryMethodIds.find((id) => isDeliveryConfigured(id, deliveryCountry, shippingSettings)) ?? selectedDeliveryMethod;
    const deliveryLocationId = deliveryMethod === selectedDeliveryMethod ? selectedDeliveryLocationId : '';
    // Choosing a locker while the fallback method is shown commits that method as the selection.
    const setDeliveryLocationId = (id: string): void => {
        if (deliveryMethod !== selectedDeliveryMethod) setDeliveryMethodState(deliveryMethod);
        setSelectedDeliveryLocationId(id);
    };
    const [pickupStoreId, setPickupStoreId] = useState('');
    const [cashLockAlert, setCashLockAlert] = useState(false);
    const [promoCode, setPromoCode] = useState('');
    const [promoQuote, setPromoQuote] = useState<{ code: string; discount: number; signature: string } | null>(null);
    /** The server refused the order because it costs something else now; the customer decides. */
    const [changedTotal, setChangedTotal] = useState<{ shown: number; current: number } | null>(null);
    const [offerRevision, setOfferRevision] = useState(0);
    const [bonusApplied, setBonusApplied] = useState(false);
    const [termsAccepted, setTermsAccepted] = useState(false);
    const [promoError, setPromoError] = useState('');
    const [submitted, setSubmitted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const {
        enabled: turnstileEnabled,
        token: turnstileToken,
        setContainer: setTurnstileContainer,
        render: renderTurnstile,
        reset: resetTurnstile,
    } = useTurnstile();
    const applyBtnRef = useRef<HTMLButtonElement>(null);
    const selectedItemIds = React.useMemo(() => {
        const raw = searchParams.get('items');
        if (!raw) return null;

        return raw
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean);
    }, [searchParams]);

    const checkoutItems = React.useMemo(() => {
        if (!selectedItemIds) return items;

        const selectedSet = new Set(selectedItemIds);
        return items.filter((item) => selectedSet.has(item.lineKey));
    }, [items, selectedItemIds]);

    const subtotal = React.useMemo(
        () =>
            checkoutItems.reduce(
                (sum, item) => sum + calculatePrice(item, item.quantity) * item.quantity,
                0
            ),
        [checkoutItems]
    );
    const beginCheckoutTrackedRef = useRef(false);

    React.useEffect(() => {
        const attempt = (): void => {
            if (beginCheckoutTrackedRef.current || checkoutItems.length === 0) return;
            const sent = trackBeginCheckout(
                checkoutItems.map((item) => ({
                    id: item.id,
                    sku: item.sku,
                    title: getLocalizedCartItemTitle(item, language, t),
                    brand: item.brand,
                    category: item.category,
                    price: calculatePrice(item, item.quantity),
                    quantity: item.quantity,
                    variant: item.variantLabel,
                })),
                subtotal
            );
            if (sent) beginCheckoutTrackedRef.current = true;
        };

        attempt();
        window.addEventListener(GA4_READY_EVENT, attempt);
        return () => window.removeEventListener(GA4_READY_EVENT, attempt);
    }, [checkoutItems, language, subtotal, t]);

    const quotedCampaign = useCartCampaignOffer(checkoutItems, true, offerRevision);
    const campaignOffer: typeof quotedCampaign = Math.round(quotedCampaign.discount * 100) <= Math.round(subtotal * 100)
        ? quotedCampaign
        : { discount: 0, freeShipping: false, evaluationStatus: 'failed' };
    const promoItems = checkoutItems.map(({ id, quantity, selectedVariants }) => ({ id, quantity, variantKey: buildVariantKey(selectedVariants) }));
    const promoSignature = JSON.stringify([promoItems, subtotal, formData.email]);
    // A money quote expires when the lines, their price or its customer change.
    const activePromo = promoQuote?.signature === promoSignature ? promoQuote : null;
    const appliedPromo = activePromo?.code;
    const appliedPromoDiscountPct = activePromo?.discount ?? null;

    // Оплата при получении возможна только в офисе (Rencēnu 10A) —
    // требуется самовывоз именно из «Рига Офис».
    const cashUnavailable = deliveryMethod !== 'pickup' || pickupStoreId !== 'riga-office';
    if (items.length === 0) {
        return <EmptyCartView t={t} />;
    }

    if (selectedItemIds && checkoutItems.length === 0) {
        return <NoSelectedItemsView t={t} />;
    }

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>): void => {
        editedFields.current.add(e.target.name);
        if (e.target.name === 'country') setSelectedDeliveryLocationId('');
        setFormData((prev) => ({
            ...prev,
            [e.target.name]: e.target.value,
        }));
        if (errors[e.target.name]) {
            setErrors((prev) => {
                const newErrors = { ...prev };
                delete newErrors[e.target.name];
                return newErrors;
            });
        }
    };

    const handleApplyPromo = async (): Promise<void> => {
        setPromoError('');
        if (!promoCode.trim()) {
            const message = t('checkout.promo.enter');
            setPromoError(message);
            showToast(message, 'error');
            return;
        }

        try {
            const data = await validatePromoCode({
                code: promoCode,
                email: formData.email,
                items: promoItems,
            });
            if (!data.valid || Math.round((data.discount ?? 0) * 100) > Math.round(subtotal * 100)) {
                const message = t('checkout.promo.invalid');
                setPromoError(message);
                showToast(message, 'error');
                return;
            }
            setPromoQuote({ code: data.code ?? promoCode, discount: data.discount ?? 0, signature: promoSignature });
            if (applyBtnRef.current) burstConfetti(applyBtnRef.current);
        } catch {
            const message = t('checkout.promo.invalid');
            setPromoError(message);
            showToast(message, 'error');
        }
    };

    const handleSubmit = async (e: React.FormEvent): Promise<void> => {
        e.preventDefault();
        // Free units were promised for this amount. Other orders keep the server total without a question.
        await placeOrder(campaignOffer.giftRules ? finalGrandTotal : undefined);
    };

    /** `expectedTotal` is the amount the customer agreed to; the server refuses any other one. */
    const placeOrder = async (expectedTotal: number | undefined): Promise<void> => {
        setChangedTotal(null);
        if (campaignOffer.evaluationStatus !== 'ready') {
            showToast(t('checkout.errors.campaignEvaluation'), 'error');
            if (campaignOffer.evaluationStatus === 'failed') setOfferRevision((revision) => revision + 1);
            return;
        }
        if (!shippingSettings.shippingReady || !isDeliveryAvailable(deliveryMethod, formData.country ?? 'LV', shippingSettings, { city: formData.city })) {
            showToast(t('checkout.deliveryUnavailable', 'Delivery is unavailable. Select another method.'), 'error');
            return;
        }
        setIsSubmitting(true);

        if (!isCheckoutAllowedForRole) {
            showToast(
                'Для роли менеджера оформление заказа недоступно',
                'error'
            );
            setIsSubmitting(false);
            return;
        }

        const newErrors = validateCheckoutForm(
            { formData, deliveryMethod, deliveryLocationId, pickupStoreId, termsAccepted },
            t
        );
        // Страховка от рассинхрона UI: наличные только при самовывозе из офиса.
        if (formData.paymentMethod === 'cash' && cashUnavailable) {
            showToast(t('checkout.payment.cashNote'), 'error');
            setIsSubmitting(false);
            return;
        }
        if (newErrors.terms) {
            showToast(t('checkout.errors.terms'), 'error');
        }

        if (Object.keys(newErrors).length > 0) {
            setErrors(newErrors);
            setIsSubmitting(false);
            return;
        }

        const wholesaleGuard = getWholesaleOrderGuard(subtotal);
        if (!wholesaleGuard.isMinimumReached) {
            const message = `${t('checkout.minimumOrder')} ${t(
                'checkout.wholesale.requiredAmount'
            )}: ${formatCurrency(wholesaleGuard.minOrderAmount)}`;
            showToast(message, 'error');
            setIsSubmitting(false);
            return;
        }

        const legalDetails = formData.customerType === 'company'
            ? {
                  customerType: 'company' as const,
                  companyName: formData.companyName.trim(),
                  regNumber: formData.regNumber.trim(),
                  vatNumber: formData.vatNumber.trim() || undefined,
                  legalAddress: formData.legalAddress.trim(),
                  bankName: formData.bankName.trim(),
                  iban: formData.iban.trim(),
              }
            : { customerType: 'individual' as const, invoicePersonalCode: invoicePersonalCode.trim() || undefined };

        // Create order — the server assigns the canonical id (client counters collide across browsers)
        const orderData = {
            createdAt: new Date(),
            legalDetails,
            items: checkoutItems.map((item) => ({
                ...item,
                price: calculatePrice(item, item.quantity),
            })),
            subtotal,
            tax: taxAmount,
            delivery: deliveryFee,
            deliveryMethod,
            deliveryLocationId: deliveryLocationId || undefined,
            pickupStoreId: deliveryMethod === 'pickup' ? pickupStoreId : undefined,
            promoCode: appliedPromo,
            discount,
            total: finalGrandTotal,
            expectedTotal,
            expectedVatModel: shippingSettings.newOrderVatModel,
            bonusSpent: bonusSpentPoints > 0 ? bonusSpentPoints : undefined,
            paymentStatus: 'unpaid' as import('@/lib/orders-store').PaymentStatus,
            paymentProvider: 'manual' as const,
            language: language as string,
            ...formData,
        };

        // Persist server-side first: the server generates the unique order id. If this
        // fails, the order exists nowhere (no DB row, no confirmation email, no admin
        // notification) — checkout must stop here rather than fake a success screen.
        const createResult = await createCheckoutOrder(orderData, turnstileToken);
        if (!createResult.ok) {
            if (createResult.reason === 'order_total_changed') {
                setChangedTotal({ shown: finalGrandTotal, current: createResult.total });
                setOfferRevision((revision) => revision + 1);
            } else {
                showToast(checkoutOrderFailureMessage(createResult.reason, t), 'error');
            }
            if (createResult.reason !== 'invalid_response') resetTurnstile();
            setIsSubmitting(false);
            return;
        }
        const { orderId, paymentUrl } = createResult;

        const canonical = createResult.order;
        const order = {
            ...canonical,
            createdAt: new Date(canonical.createdAt),
            deliveryMethod: canonical.deliveryMethod as import('@/lib/orders-store').DeliveryMethod,
            items: canonical.items.map((item, index) => ({
                ...item,
                lineKey: item.lineKey ?? `${orderId}:${index}`,
                category: item.category as import('@/data/products').CategoryType,
            })),
        };
        addOrder(order);

        // Silently keep the address book in sync so next checkout prefills from it.
        // Fixed id → repeat orders update the same row instead of piling up duplicates.
        const addressToSave = buildSaveBackAddress(currentUser, formData);
        if (addressToSave) {
            upsertForEmail(addressToSave.email, addressToSave);
        }

        // Сервер дебетовал/кредитовал баллы при создании заказа — подтягиваем свежий баланс.
        if (currentUser) {
            await syncBonusBalanceFromServer();
        }

        // B2B: Generate invoice if customer has payment terms
        const paymentTermDays = company?.paymentTermDays ?? 0;
        if (paymentTermDays > 0 && currentUser?.companyId) {
            const createInvoice = useInvoicesStore.getState().createInvoice;
            const issuedDate = new Date();
            const dueDate = new Date(issuedDate);
            dueDate.setDate(dueDate.getDate() + paymentTermDays);

            const invoiceId = await createInvoice({
                companyId: currentUser.companyId,
                orderId,
                subtotal: order.subtotal,
                taxRate: 21,
                taxAmount: order.tax,
                total: order.total,
                status: 'issued',
                issuedDate,
                dueDate,
                paidDate: undefined,
                notes: `Заказ #${orderId} от ${issuedDate.toLocaleDateString('ru-RU')}`,
            });

            // Log invoice creation
            logAuditAction(
                currentUser.companyId,
                currentUser.id,
                'invoice_issued',
                {
                    invoiceId,
                    orderId,
                    amount: order.total,
                    dueDate: dueDate.toISOString(),
                },
                { userName: currentUser.name, userEmail: currentUser.email }
            );
        }

        checkoutItems.forEach((item) => removeItem(item.lineKey));
        setSubmitted(true);

        // Redirect to Paysera's hosted payment page when paying online;
        // otherwise to the order confirmation page (bank/cash stay unpaid until staff confirm).
        setTimeout(() => {
            setIsSubmitting(false);
            window.location.href = paymentUrl ?? `/order/${orderId}`;
        }, 500);
    };

    if (submitted) {
        return <CheckoutSuccessView t={t} />;
    }

    if (!isCheckoutAllowedForRole) {
        return <CheckoutRoleBlockedView t={t} />;
    }

    const wholesaleGuard = getWholesaleOrderGuard(subtotal);
    const userBonusBalance = currentUser?.bonusPoints ?? 0;
    const earnItems = checkoutItems.map((item) => ({
        price: calculatePrice(item, item.quantity),
        quantity: item.quantity,
        bonusRate: item.bonusRate,
    }));
    const bonusApplicable = bonusProgram.enabled && !!currentUser && userBonusBalance > 0;
    const {
        discount,
        subtotalAfterDiscount,
        deliveryFee,
        taxAmount,
        grandTotal,
        maxBonusSpendPoints,
        maxBonusDiscount,
        bonusSpentPoints,
        bonusDiscount,
        finalGrandTotal,
        bonusToEarn,
        adjustedBonusToEarn,
    } = calculateCheckoutTotals({
        subtotal,
        vatModel: shippingSettings.newOrderVatModel,
        appliedPromo,
        appliedPromoDiscountPct,
        campaignDiscount: campaignOffer.discount,
        campaignLineDiscounts: campaignOffer.lineDiscounts,
        campaignGiftRules: campaignOffer.giftRules,
        campaignLineTerms: campaignOffer.lineTerms,
        freeShipping: campaignOffer.freeShipping,
        deliveryMethod,
        country: formData.country,
        shippingSettings,
        bonusApplicable,
        bonusApplied,
        bonusBalance: userBonusBalance,
        maxBonusSpendPercent: bonusProgram.maxSpendPercent,
        earnItems,
        earnConfig: bonusProgram,
    });

    return {
        shippingSettings,
        t,
        language,
        showToast,
        searchParams,
        items,
        removeItem,
        updateQuantity,
        addOrder,
        bonusProgram,
        currentUser,
        isCheckoutAllowedForRole,
        getCompany,
        syncFromDb,
        locale,
        formatCurrency,
        company,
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
        promoCode,
        setPromoCode,
        appliedPromo,
        clearAppliedPromo: () => setPromoQuote(null),
        appliedPromoDiscountPct,
        campaignOffer,
        bonusApplied,
        setBonusApplied,
        termsAccepted,
        setTermsAccepted,
        promoError,
        setPromoError,
        submitted,
        isSubmitting,
        errors,
        setErrors,
        turnstileEnabled,
        turnstileToken,
        setTurnstileContainer,
        renderTurnstile,
        resetTurnstile,
        applyBtnRef,
        selectedItemIds,
        checkoutItems,
        subtotal,
        cashUnavailable,
        handleChange,
        handleApplyPromo,
        handleSubmit,
        placeOrder,
        changedTotal,
        setChangedTotal,
        discount,
        subtotalAfterDiscount,
        deliveryFee,
        taxAmount,
        grandTotal,
        wholesaleGuard,
        userBonusBalance,
        bonusToEarn,
        bonusApplicable,
        maxBonusSpendPoints,
        maxBonusDiscount,
        bonusDiscount,
        finalGrandTotal,
        adjustedBonusToEarn,
    };
}

export function useCheckoutPage(): ReturnType<typeof useCheckoutPageState> {
  return useCheckoutPageState()
}
