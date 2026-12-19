import { useMemo } from 'react';
import type { Order } from '@/lib/orders-store';
import type { CartItem } from '@/lib/cart-store';

type OrderFilter = 'all' | 'active' | 'completed';

type AccountOrdersResult = {
    activeOrdersCount: number;
    completedOrdersCount: number;
    filteredOrders: Order[];
    getOrderFilterButtonClasses: (filter: OrderFilter) => string;
    getStatusLabel: (status: string, t?: (key: string) => string) => string;
    getStatusClasses: (status: string) => string;
    handleRepeatOrder: (
        orderId: string,
        orders: Order[],
        replaceWithItems: (items: CartItem[]) => boolean,
        router: { push: (href: string) => void },
        notify: (message: string, type?: 'success' | 'error' | 'info') => void,
        labels: { updated: string; unavailable: string; empty: string; failed: string }
    ) => Promise<void>;
    getDeliveryLabel: (deliveryMethod: string, t?: (key: string) => string) => string;
};

function useAccountOrdersImpl(
    userOrders: Order[],
    getOrderStatus: (id: string) => string,
    orderFilter: OrderFilter
): AccountOrdersResult {
    const activeOrdersCount = useMemo(() => userOrders.filter((order) => {
        const status = getOrderStatus(order.id);
        return status !== 'delivered' && status !== 'cancelled';
    }).length, [userOrders, getOrderStatus]);

    const completedOrdersCount = userOrders.length - activeOrdersCount;

    const filteredOrders = useMemo(() => userOrders.filter((order) => {
        const status = getOrderStatus(order.id);
        if (orderFilter === 'active') return status !== 'delivered' && status !== 'cancelled';
        if (orderFilter === 'completed') return status === 'delivered' || status === 'cancelled';
        return true;
    }), [userOrders, getOrderStatus, orderFilter]);

    const getOrderFilterButtonClasses = (filter: 'all' | 'active' | 'completed'): string => {
        const baseClass = 'flex-1 rounded-xl px-3 py-2 text-sm transition md:flex-none';
        if (orderFilter !== filter) {
            return `${baseClass} text-gray-600 dark:text-gray-300`;
        }
        if (filter === 'active') {
            return `${baseClass} bg-amber-50 text-amber-700 shadow-sm ring-1 ring-amber-200 dark:bg-amber-900/40 dark:text-amber-200 dark:ring-amber-800`;
        }
        if (filter === 'completed') {
            return `${baseClass} bg-emerald-50 text-emerald-700 shadow-sm ring-1 ring-emerald-200 dark:bg-emerald-900/40 dark:text-emerald-200 dark:ring-emerald-800`;
        }
        return `${baseClass} bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-gray-100`;
    };

    const getStatusLabel = (status: string, t?: (key: string) => string): string => {
        if (!t) return status;
        if (status === 'confirmed') return t('order.status.confirmed');
        if (status === 'shipped') return t('order.status.shipped');
        if (status === 'delivered') return t('order.status.delivered');
        if (status === 'cancelled') return t('order.status.cancelled');
        return t('order.status.pending');
    };

    const getStatusClasses = (status: string): string => {
        if (status === 'confirmed')
            return 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-200';
        if (status === 'shipped')
            return 'bg-primary/10 text-primary dark:bg-primary/40 dark:text-primary/60';
        if (status === 'delivered')
            return 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-200';
        if (status === 'cancelled')
            return 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-200';
        return 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-200';
    };

    const handleRepeatOrder = (
        orderId: string,
        orders: Order[],
        replaceWithItems: (items: CartItem[]) => boolean,
        router: { push: (href: string) => void },
        notify: (message: string, type?: 'success' | 'error' | 'info') => void,
        labels: { updated: string; unavailable: string; empty: string; failed: string }
    ): Promise<void> => {
        const order = orders.find((item) => item.id === orderId);
        if (!order) return Promise.resolve();
        return fetch(`/api/orders/${encodeURIComponent(orderId)}/repeat`, { method: 'POST' })
            .then(async (response) => {
                if (!response.ok) throw new Error(`repeat:${response.status}`);
                return response.json() as Promise<{
                    items: CartItem[];
                    changes: unknown[];
                    unavailableItems: unknown[];
                }>;
            })
            .then(({ items, changes, unavailableItems }) => {
                if (!items.length) {
                    notify(labels.empty, 'error');
                    return;
                }
                if (!replaceWithItems(items)) return;
                if (changes.length) notify(labels.updated, 'info');
                if (unavailableItems.length) notify(labels.unavailable, 'info');
                router.push('/cart');
            })
            .catch(() => notify(labels.failed, 'error'));
    };

    const getDeliveryLabel = (deliveryMethod: string, t?: (key: string) => string): string => {
        if (!t) return deliveryMethod;
        if (deliveryMethod === 'courier') return t('account.deliveryCourier');
        if (deliveryMethod === 'pickup') return t('account.deliveryPickup');
        return t('account.deliveryPost');
    };

    return {
        activeOrdersCount,
        completedOrdersCount,
        filteredOrders,
        getOrderFilterButtonClasses,
        getStatusLabel,
        getStatusClasses,
        handleRepeatOrder,
        getDeliveryLabel,
    };
}

export const useAccountOrders: typeof useAccountOrdersImpl = useAccountOrdersImpl;
