'use client';

import { useEffect, useState } from 'react';
import { previewReturnRefund, type ReturnItem } from '@/lib/returns-store';

type Preview = Awaited<ReturnType<typeof previewReturnRefund>>;

/** Refund the server calculates for these lines; null while it is being calculated. */
export function useReturnRefundPreview(
    orderId: string | undefined,
    items: ReadonlyArray<Pick<ReturnItem, 'productId' | 'lineKey' | 'quantity'>>
): Preview | null {
    const request = JSON.stringify([orderId, items.map(({ productId, lineKey, quantity }) => ({ productId, lineKey, quantity }))]);
    const enabled = !!orderId && items.length > 0;
    const [result, setResult] = useState<{ request: string; preview: Preview } | null>(null);

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            const [id, rows] = JSON.parse(request) as [string, Parameters<typeof previewReturnRefund>[1]];
            void previewReturnRefund(id, rows, controller.signal).then((preview) => {
                if (!controller.signal.aborted) setResult({ request, preview });
            });
        }, 200);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [request, enabled]);

    return enabled && result?.request === request ? result.preview : null;
}
