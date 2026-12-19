'use client';
import { stores } from '@/data/stores';

import Image from 'next/image';
import { useTranslation } from '@/lib/use-translation';
import { DeliveryLocationPicker } from '@/components/DeliveryLocationPicker';
import { Input } from '@/components/ui/input';
import { useShippingSettings } from '@/lib/use-shipping-settings';
import { checkoutDeliveryMethodIds, DELIVERY_METHOD_LABEL_KEYS, requiresDeliveryLocation, isDeliveryConfigured, isLegacyCourierMethod, calcDeliveryFee, type CheckoutDeliveryMethod } from '@/lib/delivery';
import { calculateOrderEditSummary, willRecalculateCampaigns, willRecalculateGift, willRecalculateSecondItemDiscount } from './order-edit-summary';
import type { useAdminOrdersPage } from './useAdminOrdersPage';
import { useAdminLocale } from '@/lib/use-admin-locale';
import { localizeVariantGroupName, localizeVariantLabel } from '@/lib/variant-group-label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { canAddWithVariants, chosenVariants } from './order-edit-model';

type OrdersState = ReturnType<typeof useAdminOrdersPage>;
type Order = OrdersState['pageItems'][number];

export function OrderEditForm({ order, state }: { order: Order; state: OrdersState }): React.ReactElement | null {
    const { l } = useAdminLocale();
    const { t, language } = useTranslation();
    const shippingSettings = useShippingSettings();
    const {
        editingOrderId, editItems, editAddress, setEditAddress, editCity, setEditCity,
        editDeliveryLocationId, setEditDeliveryLocationId, editCountry, setEditCountry, editPostalCode, setEditPostalCode, editDelivery, setEditDelivery, editProductSearch,
        setEditProductSearch, editSaving, editProductResults, cancelEdit, saveEdit, editUpdateQty,
        editAddProduct, variantProduct, variantChoice, setVariantChoice, confirmVariantProduct, cancelVariantProduct,
    } = state;
    if (editingOrderId !== order.id) return null;
    // A historical order may keep its legacy courier method; it is never offered otherwise.
    const historicalCourier = isLegacyCourierMethod(order.deliveryMethod) ? order.deliveryMethod as CheckoutDeliveryMethod : null;
    const editableDeliveryMethodIds: readonly CheckoutDeliveryMethod[] = historicalCourier ? [historicalCourier, ...checkoutDeliveryMethodIds] : checkoutDeliveryMethodIds;

    return (

                                        <div className="rounded-xl border-2 border-primary/30 dark:border-primary/50 bg-primary/5/30 dark:bg-primary/20/10 p-4 space-y-5">
                                            <p className="text-sm font-semibold text-primary dark:text-primary/60">
                                                {l('Редактирование заказа', 'Edit order', 'Pasūtījuma rediģēšana')}
                                            </p>

                                            <label>{l('Страна', 'Country', 'Valsts')}<select className="ml-3 rounded border bg-card p-2" value={editCountry} onChange={e => { setEditCountry(e.target.value as typeof editCountry); setEditDeliveryLocationId(''); }}><option value="LV">LV</option><option value="LT">LT</option><option value="EE">EE</option></select></label>
                                            {/* Address */}
                                            <div className="space-y-2">
                                                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                                    {l('Адрес доставки', 'Delivery address', 'Piegādes adrese')}
                                                </p>
                                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                                    <Input
                                                        value={editAddress}
                                                        onChange={(e) =>
                                                            setEditAddress(e.target.value)
                                                        }
                                                        placeholder={l('Адрес', 'Address', 'Adrese')}
                                                        className="sm:col-span-2 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                                                    />
                                                    <Input
                                                        value={editPostalCode}
                                                        onChange={(e) =>
                                                            setEditPostalCode(e.target.value)
                                                        }
                                                        placeholder={l('Индекс', 'Postal code', 'Pasta indekss')}
                                                        className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                                                    />
                                                    <Input
                                                        value={editCity}
                                                        onChange={(e) =>
                                                            setEditCity(e.target.value)
                                                        }
                                                        placeholder={l('Город', 'City', 'Pilsēta')}
                                                        className="sm:col-span-3 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                                                    />
                                                </div>
                                            </div>

                                            {editDelivery === 'pickup' && (
                                                <label>{l('Магазин самовывоза', 'Pickup store', 'Saņemšanas veikals')}
                                                    <select required value={state.editPickupStoreId} onChange={e => state.setEditPickupStoreId(e.target.value)} className="ml-3 rounded border bg-card p-2">
                                                        <option value="">{l('Выберите магазин', 'Select store', 'Izvēlieties veikalu')}</option>
                                                        {stores.map(store => <option key={store.id} value={store.id}>{store.address.lv}</option>)}
                                                    </select>
                                                </label>
                                            )}
                                            {requiresDeliveryLocation(editDelivery) && <DeliveryLocationPicker key={editDelivery + ':' + (editCountry)} method={editDelivery} country={editCountry} value={editDeliveryLocationId} onChange={setEditDeliveryLocationId} />}
                                            {/* Delivery method */}
                                            <div className="space-y-2">
                                                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                                    {l('Способ доставки', 'Delivery method', 'Piegādes veids')}
                                                </p>
                                                <div className="flex flex-wrap gap-2">
                                                    {editableDeliveryMethodIds.filter(dm => dm === historicalCourier || isDeliveryConfigured(dm, editCountry, shippingSettings)).map(
                                                        (dm) => (
                                                            <button
                                                                key={dm}
                                                                type="button"
                                                                onClick={() => { setEditDelivery(dm); setEditDeliveryLocationId(''); }}
                                                                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                                                                    editDelivery === dm
                                                                        ? 'border-primary/70 bg-primary/10 text-primary dark:border-primary dark:bg-primary/40 dark:text-primary/60'
                                                                        : 'border-border text-muted-foreground hover:border-gray-400'
                                                                }`}
                                                            >
                                                                {t(DELIVERY_METHOD_LABEL_KEYS[dm])}{' '}
                                                                {calcDeliveryFee(dm, order.subtotal - order.discount, editCountry, shippingSettings) === 0
                                                                    ? l('(бесплатно)', '(free)', '(bez maksas)')
                                                                    : `(€${calcDeliveryFee(dm, order.subtotal - order.discount, editCountry, shippingSettings)})`}
                                                            </button>
                                                        )
                                                    )}
                                                </div>
                                            </div>

                                            {/* Items */}
                                            <div className="space-y-2">
                                                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                                    {l('Позиции заказа', 'Order items', 'Pasūtījuma pozīcijas')}
                                                </p>
                                                <div className="rounded-lg border border-border divide-y divide-border bg-card">
                                                    {editItems.map((item) => (
                                                        <div
                                                            key={item.lineKey}
                                                            className="flex items-center gap-3 px-3 py-2.5"
                                                        >
                                                            {item.image && (
                                                                <Image
                                                                    unoptimized
                                                                    src={item.image}
                                                                    alt=""
                                                                    width={36}
                                                                    height={36}
                                                                    className="w-9 h-9 rounded object-cover shrink-0"
                                                                />
                                                            )}
                                                            <div className="flex-1 min-w-0">
                                                                <p className="text-sm text-foreground truncate">
                                                                    {item.title}
                                                                </p>
                                                                {item.variantLabel && (
                                                                    <p className="text-xs text-muted-foreground truncate">
                                                                        {localizeVariantLabel(item.variantLabel, language)}
                                                                    </p>
                                                                )}
                                                            </div>
                                                            <span className="text-xs text-muted-foreground shrink-0">
                                                                €{item.price.toFixed(2)}
                                                            </span>
                                                            <div className="flex items-center gap-1 shrink-0">
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        editUpdateQty(
                                                                            item.lineKey,
                                                                            item.quantity - 1
                                                                        )
                                                                    }
                                                                    className="h-6 w-6 rounded border border-border text-muted-foreground hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center justify-center text-base leading-none"
                                                                >
                                                                    −
                                                                </button>
                                                                <span className="w-7 text-center text-sm tabular-nums">
                                                                    {item.quantity}
                                                                </span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        editUpdateQty(
                                                                            item.lineKey,
                                                                            item.quantity + 1
                                                                        )
                                                                    }
                                                                    className="h-6 w-6 rounded border border-border text-muted-foreground hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center justify-center text-base leading-none"
                                                                >
                                                                    +
                                                                </button>
                                                            </div>
                                                            <span className="text-sm font-medium text-foreground w-16 text-right tabular-nums shrink-0">
                                                                €
                                                                {(
                                                                    item.price * item.quantity
                                                                ).toFixed(2)}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    editUpdateQty(item.lineKey, 0)
                                                                }
                                                                className="text-muted-foreground hover:text-red-500 dark:hover:text-red-400 text-lg leading-none shrink-0"
                                                            >
                                                                ×
                                                            </button>
                                                        </div>
                                                    ))}
                                                </div>

                                                {/* Add product search */}
                                                <div className="relative">
                                                    <Input
                                                        value={editProductSearch}
                                                        onChange={(e) =>
                                                            setEditProductSearch(e.target.value)
                                                        }
                                                        placeholder={l('Добавить товар (введите название или SKU)...', 'Add product (enter name or SKU)...', 'Pievienot preci (ievadiet nosaukumu vai SKU)...')}
                                                        className="w-full rounded-lg border border-dashed border-primary/50 dark:border-primary/50 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary placeholder:text-gray-400"
                                                    />
                                                    {editProductResults.length > 0 && (
                                                        <div className="absolute z-30 left-0 right-0 top-full mt-1 rounded-lg border border-border bg-card shadow-xl max-h-60 overflow-y-auto">
                                                            {editProductResults.map((p) => (
                                                                <button
                                                                    key={p.id}
                                                                    type="button"
                                                                    onClick={() =>
                                                                        editAddProduct(p)
                                                                    }
                                                                    className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-primary/5 dark:hover:bg-primary/10 border-b border-border last:border-0"
                                                                >
                                                                    {p.image && (
                                                                        <Image
                                                                            unoptimized
                                                                            src={p.image}
                                                                            alt=""
                                                                            width={32}
                                                                            height={32}
                                                                            className="h-8 w-8 rounded object-cover shrink-0"
                                                                        />
                                                                    )}
                                                                    <div className="min-w-0 flex-1">
                                                                        <p className="text-sm text-foreground truncate">
                                                                            {p.title}
                                                                        </p>
                                                                        <p className="text-xs text-muted-foreground">
                                                                            {p.brand}
                                                                            {p.sku
                                                                                ? ` · ${p.sku}`
                                                                                : ''}
                                                                        </p>
                                                                    </div>
                                                                    <span className="text-sm font-semibold text-foreground shrink-0">
                                                                        €{p.price.toFixed(2)}
                                                                    </span>
                                                                </button>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Options of a product being added: required groups must be chosen */}
                                            {variantProduct && (
                                                <div className="order-edit__variant-picker space-y-3 rounded-lg border border-border bg-card p-3" data-testid="order-edit-variant-picker">
                                                    <p className="text-sm font-medium text-foreground">{variantProduct.title}</p>
                                                    {(variantProduct.variantGroups ?? []).map((group) => (
                                                        <div key={group.name} className="flex flex-col gap-1">
                                                            <span className="text-xs font-medium text-muted-foreground">
                                                                {localizeVariantGroupName(group.name, language)}
                                                                {group.required && <span className="text-destructive ml-1">*</span>}
                                                            </span>
                                                            <Select
                                                                value={variantChoice[group.name] ?? ''}
                                                                onValueChange={(value) => setVariantChoice((prev) => ({ ...prev, [group.name]: value }))}
                                                            >
                                                                <SelectTrigger aria-label={localizeVariantGroupName(group.name, language)} className="w-full">
                                                                    <SelectValue placeholder={l('Выберите вариант', 'Choose an option', 'Izvēlieties variantu')} />
                                                                </SelectTrigger>
                                                                <SelectContent>
                                                                    {group.options.map((option) => (
                                                                        <SelectItem key={option.value} value={option.value}>
                                                                            {option.value}
                                                                            {option.priceAdjustment
                                                                                ? ` (${option.priceAdjustment > 0 ? '+' : '−'}€${Math.abs(option.priceAdjustment).toFixed(2)})`
                                                                                : ''}
                                                                        </SelectItem>
                                                                    ))}
                                                                </SelectContent>
                                                            </Select>
                                                        </div>
                                                    ))}
                                                    <div className="flex justify-end gap-2">
                                                        <Button type="button" variant="outline" size="sm" onClick={cancelVariantProduct}>
                                                            {l('Отмена', 'Cancel', 'Atcelt')}
                                                        </Button>
                                                        <Button
                                                            type="button"
                                                            size="sm"
                                                            disabled={!canAddWithVariants(variantProduct, chosenVariants(variantProduct, variantChoice))}
                                                            onClick={confirmVariantProduct}
                                                        >
                                                            {l('Добавить в заказ', 'Add to order', 'Pievienot pasūtījumam')}
                                                        </Button>
                                                    </div>
                                                </div>
                                            )}

                                            {/* Recalculated summary */}
                                            {editItems.length > 0 &&
                                                (() => {
                                                    const { subtotal: newSub, delivery: newDel, discount: newDisc, total: newTotal } =
                                                        calculateOrderEditSummary({ ...order, country: editCountry }, editItems, editDelivery, shippingSettings);
                                                    return (
                                                        <div className="flex justify-end">
                                                            <div className="text-sm space-y-1 min-w-[220px]">
                                                                <div className="flex justify-between gap-4 text-muted-foreground">
                                                                    <span>{l('Товары', 'Products', 'Preces')}</span>
                                                                    <span className="tabular-nums">
                                                                        €{newSub.toFixed(2)}
                                                                    </span>
                                                                </div>
                                                                {newDisc > 0 && (
                                                                    <div className="flex justify-between gap-4 text-emerald-600 dark:text-emerald-400">
                                                                        <span>{l('Скидка', 'Discount', 'Atlaide')}</span>
                                                                        <span className="tabular-nums">
                                                                            −€
                                                                            {newDisc.toFixed(2)}
                                                                        </span>
                                                                    </div>
                                                                )}
                                                                <div className="flex justify-between gap-4 text-muted-foreground">
                                                                    <span>{l('Доставка', 'Delivery', 'Piegāde')}</span>
                                                                    <span className="tabular-nums">
                                                                        {newDel === 0
                                                                            ? l('Бесплатно', 'Free', 'Bez maksas')
                                                                            : `€${newDel.toFixed(
                                                                                  2
                                                                              )}`}
                                                                    </span>
                                                                </div>
                                                                <div className="flex justify-between gap-4 font-bold text-base text-foreground pt-1 border-t border-border">
                                                                    <span>{l('Итого', 'Total', 'Kopā')}</span>
                                                                    <span className="tabular-nums">
                                                                        €{newTotal.toFixed(2)}
                                                                    </span>
                                                                </div>
                                                                {willRecalculateGift(order, editItems) && (
                                                                    <p role="status" className="order-edit-summary__gift-note max-w-[260px] text-xs text-amber-700 dark:text-amber-400">
                                                                        {l(
                                                                            'Бесплатные товары акции будут пересчитаны при сохранении — скидка и итог могут измениться.',
                                                                            'The free items of the campaign are recalculated on save — the discount and total may change.',
                                                                            'Akcijas bezmaksas preces tiks pārrēķinātas saglabājot — atlaide un kopsumma var mainīties.'
                                                                        )}
                                                                    </p>
                                                                )}
                                                                {willRecalculateCampaigns(order, editItems) && (
                                                                    <p role="status" className="order-edit-summary__campaigns-note max-w-[260px] text-xs text-amber-700 dark:text-amber-400">
                                                                        {l(
                                                                            'Скидки акций будут пересчитаны при сохранении — скидка и итог могут измениться.',
                                                                            'The campaign discounts are recalculated on save — the discount and total may change.',
                                                                            'Akciju atlaides tiks pārrēķinātas saglabājot — atlaide un kopsumma var mainīties.'
                                                                        )}
                                                                    </p>
                                                                )}
                                                                {willRecalculateSecondItemDiscount(order, editItems) && (
                                                                    <p role="status" className="order-edit-summary__second-item-note max-w-[260px] text-xs text-amber-700 dark:text-amber-400">
                                                                        {l(
                                                                            'Скидка «2-й товар» будет пересчитана при сохранении — скидка и итог могут измениться.',
                                                                            'The second-item discount is recalculated on save — the discount and total may change.',
                                                                            'Otrās preces atlaide tiks pārrēķināta saglabājot — atlaide un kopsumma var mainīties.'
                                                                        )}
                                                                    </p>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })()}

                                            {/* Save / Cancel */}
                                            <div className="flex gap-2 pt-1">
                                                <button
                                                    type="button"
                                                    disabled={editSaving || editItems.length === 0}
                                                    onClick={() => saveEdit(order)}
                                                    className="rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground px-4 py-2 text-sm font-medium disabled:opacity-40 transition-colors"
                                                >
                                                    {editSaving
                                                        ? l('Сохранение...', 'Saving...', 'Saglabā...')
                                                        : l('Сохранить изменения', 'Save changes', 'Saglabāt izmaiņas')}
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={cancelEdit}
                                                    className="rounded-lg border border-border px-4 py-2 text-sm text-muted-foreground hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
                                                >
                                                    {l('Отмена', 'Cancel', 'Atcelt')}
                                                </button>
                                            </div>
                                        </div>
                                    
    );
}

