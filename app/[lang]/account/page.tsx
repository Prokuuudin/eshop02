'use client';

import AccountProfileSummary from '@/components/account/AccountProfileSummary';
import AccountBonusCard from '@/components/account/AccountBonusCard';
import { useCompanyStore } from '@/lib/company-store';
import AccountSummaryCards from '@/components/account/AccountSummaryCards';
import AccountToolsSection from '@/components/account/AccountToolsSection';
import AccountNotificationsSection from '@/components/account/AccountNotificationsSection';
import { AccountAddressesWidget } from '@/components/account/AccountAddressesWidget';
import { AccountTemplatesWidget } from '@/components/account/AccountTemplatesWidget';
import AccountOrdersSection from '@/components/account/AccountOrdersSection';
import { AccountProductNewsSection } from '@/components/account/AccountProductNewsSection';
import { AccountWishlistWidget } from '@/components/account/AccountWishlistWidget';
import { AccountViewedProductsWidget } from '@/components/account/AccountViewedProductsWidget';
import { AccountReorderSuggestionsWidget } from '@/components/account/AccountReorderSuggestionsWidget';
import { AccountReturnsSection } from '@/components/account/AccountReturnsSection';
import { AccountReviewsSection } from '@/components/account/AccountReviewsSection';
import B2BChat from '@/components/B2BChat';
import AdminAccountDashboard from '@/components/admin/AdminAccountDashboard';
import AdminMfaSection from '@/components/admin/AdminMfaSection';
import AdminStaffMfaReset from '@/components/admin/AdminStaffMfaReset';
import { getPermissionAccessLevel } from '@/lib/admin-permissions';
import { buildAccountProfileUser } from './account-profile-user';

import { useAccountOrders } from '@/hooks/useAccountOrders';
import { useLocaleHelpers } from '@/hooks/useLocaleHelpers';
import { getAccountTools } from '@/hooks/useAccountTools';
import { getAccountSummaryCards } from '@/hooks/useAccountSummary';
import { useAddressMigration } from '@/hooks/useAddressMigration';
import { useOrders } from '@/lib/orders-store';
import type { Order } from '@/lib/orders-store';
import { useAdminStore } from '@/lib/admin-store';

import { useSavedAddresses, hydrateSavedAddressesFromServer } from '@/lib/saved-addresses-store';
import { hydrateWishlistFromServer } from '@/lib/wishlist-store';
import { writeCurrentUser } from '@/lib/auth';
import { useAuthStore } from '@/lib/auth-store';
import { getLocaleFromLanguage } from '@/lib/utils';
import { useCart } from '@/lib/cart-store';
import { useToast } from '@/lib/toast-context';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import React from 'react';

export default function AccountPage(): React.ReactElement {
    const { t, language, tl } = useLocaleHelpers();
    const user = useAuthStore((state) => state.user);
    const isHydrated = useAuthStore((state) => state.isHydrated);
    const companies = useCompanyStore((state) => state.companies);
    const syncCompaniesFromDb = useCompanyStore((state) => state.syncFromDb);
    const ordersStore = useOrders();
    const { replaceWithItems } = useCart();
    const { showToast } = useToast();
    const router = useRouter();
    const { getOrderStatus } = useAdminStore();
    const { getByEmail, replaceForEmail } = useSavedAddresses();
    const allOrders = ordersStore.orders;
    const { replaceOrders } = ordersStore;
    const locale = getLocaleFromLanguage(language);
    useEffect(() => {
        if (!isHydrated || !user) return;

        // Load order history from DB and merge into Zustand
        fetch('/api/orders/my')
            .then((r) => r.json())
            .then(({ orders: dbOrders }) => {
                if (Array.isArray(dbOrders)) {
                    replaceOrders(dbOrders as Order[]);
                }
            })
            .catch(() => {});

        // Sync bonus points from DB (server is authoritative)
        fetch('/api/user/bonus')
            .then((r) => r.json())
            .then(({ bonusPoints }) => {
                if (typeof bonusPoints === 'number' && bonusPoints !== user.bonusPoints) {
                    const updated = { ...user, bonusPoints };
                    writeCurrentUser(updated);
                }
            })
            .catch(() => {});
    }, [isHydrated, replaceOrders, user]);
    // Сервер уже связал заказ с userId при оформлении (см. /api/orders/my) — тот же
    // match нужен и здесь: контактный email в чекауте не обязан совпадать с email
    // аккаунта (типичный случай — карта+ПК с синтетическим card.NNNN@client.local).
    // Фильтр по userId ИЛИ email, а не по email в одиночку.
    const userOrders = useMemo(() => allOrders.filter(
        (o) => (user?.id && o.userId === user.id) || o.email.toLowerCase() === (user?.email ?? '').toLowerCase()
    ), [allOrders, user]);
    const customerOrderStatuses = useMemo(
        () => new Map(userOrders.map((order) => [order.id, order.status] as const)),
        [userOrders]
    );
    const getCustomerOrderStatus = useCallback(
        (orderId: string): string => customerOrderStatuses.get(orderId) ?? getOrderStatus(orderId),
        [customerOrderStatuses, getOrderStatus]
    );
    const totalSpent = userOrders.reduce(
        (sum, order) => sum + (order.status === 'cancelled' ? 0 : order.total),
        0
    );
    // Points are credited on payment confirmation; unpaid orders only carry a forecast.
    const totalBonusEarned = userOrders.reduce((sum, o) => sum + (o.paymentStatus === 'paid' ? o.bonusEarned ?? 0 : 0), 0);
    const totalBonusSpent = userOrders.reduce((sum, o) => sum + (o.bonusSpent ?? 0), 0);
    const isAdmin = user?.platformRole === 'admin';
    const savedAddresses = user?.email ? getByEmail(user.email) : [];
    useEffect(() => {
        if (user?.email) void hydrateSavedAddressesFromServer(user.email, replaceForEmail);
    }, [user?.email, replaceForEmail]);
    useEffect(() => {
        if (user?.id) void hydrateWishlistFromServer();
    }, [user?.id]);
    useEffect(() => {
        if (user?.companyId) void syncCompaniesFromDb();
    }, [syncCompaniesFromDb, user?.companyId]);
    useAddressMigration(user, userOrders, getByEmail, replaceForEmail);
    const [orderFilter, setOrderFilter] = useState<'all' | 'active' | 'completed'>('all');
    const orders = useAccountOrders(userOrders, getCustomerOrderStatus, orderFilter);
    const accountTools = getAccountTools(user, tl);
    const summaryCards = getAccountSummaryCards(
        t,
        tl,
        userOrders,
        savedAddresses,
        totalSpent,
        locale
    );

    if (!isHydrated) {
        return (
            <main className="w-full px-4 py-12">
                <p className="text-muted-foreground">{t('common.loading')}</p>
            </main>
        );
    }
    if (!user) {
        return (
            <main className="w-full px-4 py-12">
                <p className="text-muted-foreground">{t('account.authRequired')}</p>
            </main>
        );
    }

    const company = user?.companyId ? companies.get(user.companyId) : null;

    if (isAdmin) {
        return (
            <main className="w-full px-4 py-12">
                <div className="mx-auto max-w-7xl">
                    <AdminAccountDashboard user={user} />
                    <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <AdminMfaSection />
                        <AdminStaffMfaReset currentUserId={user.id} />
                    </div>
                </div>
            </main>
        );
    }

    return (
        <main className="w-full px-4 py-12">
            <div className="mx-auto max-w-7xl">
                {/* Staff managers also need sign-in protection; they use the customer layout. */}
                {getPermissionAccessLevel(user) === 'manager' && (
                    <div className="mb-5">
                        <AdminMfaSection />
                    </div>
                )}
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                    <aside className="xl:col-span-4">
                        <AccountProfileSummary
                            user={buildAccountProfileUser(user, company)}
                            t={t}
                            tl={tl}
                        />
                        <div className="mt-4">
                            <AccountBonusCard
                                bonusPoints={user.bonusPoints ?? 0}
                                totalEarned={totalBonusEarned}
                                totalSpent={totalBonusSpent}
                                t={t}
                                locale={locale}
                            />
                        </div>
                        <div className="mt-4">
                            <AccountSummaryCards summaryCards={summaryCards} />
                        </div>
                        {!isAdmin && (
                            <div className="mt-4">
                                <AccountViewedProductsWidget />
                            </div>
                        )}
                        {!isAdmin && user?.id && (
                            <div className="mt-4">
                                <AccountReorderSuggestionsWidget userOrders={userOrders} userId={user.id} />
                            </div>
                        )}
                        {!isAdmin && (
                            <div className="mt-4">
                                <AccountProductNewsSection />
                            </div>
                        )}
                    </aside>
                    <div className="space-y-6 xl:col-span-8">
                        <AccountNotificationsSection />
                        <AccountToolsSection accountTools={accountTools}>
                            {!isAdmin && <AccountAddressesWidget />}
                            {!isAdmin && <AccountTemplatesWidget />}
                            {!isAdmin && <AccountWishlistWidget />}
                        </AccountToolsSection>
                        {!isAdmin && <AccountReturnsSection />}
                        {!isAdmin && <AccountReviewsSection />}
                        {!isAdmin && (
                            <AccountOrdersSection
                                userOrders={userOrders}
                                filteredOrders={orders.filteredOrders}
                                orderFilter={orderFilter}
                                setOrderFilter={(filter: string) =>
                                    setOrderFilter(filter as 'all' | 'active' | 'completed')
                                }
                                getOrderFilterButtonClasses={(filter: string) =>
                                    orders.getOrderFilterButtonClasses(
                                        filter as 'all' | 'active' | 'completed'
                                    )
                                }
                                getStatusLabel={(status) => orders.getStatusLabel(status, t)}
                                getStatusClasses={orders.getStatusClasses}
                                getOrderStatus={getCustomerOrderStatus}
                                locale={locale}
                                t={t}
                                tl={tl}
                                activeOrdersCount={orders.activeOrdersCount}
                                completedOrdersCount={orders.completedOrdersCount}
                                handleRepeatOrder={(orderId) =>
                                    void orders.handleRepeatOrder(orderId, userOrders, replaceWithItems, router, showToast, {
                                        updated: t('account.repeatOrderPricesUpdated'),
                                        unavailable: t('account.repeatOrderUnavailable'),
                                        empty: t('account.repeatOrderEmpty'),
                                        failed: t('account.repeatOrderFailed'),
                                    })
                                }
                                getDeliveryLabel={(method) => orders.getDeliveryLabel(method, t)}
                            />
                        )}
                    </div>
                </div>
            </div>
            {user?.companyId && <B2BChat />}
        </main>
    );
}
