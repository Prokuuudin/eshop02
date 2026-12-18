import type { StockGroup, StockProduct } from '@/lib/admin/dashboard-metrics';

/**
 * A stock-alerts table row: the product plus whether its `stock` number is
 * backed by real ERP data.
 *
 * `synced` mirrors the `Product.externalId !== null` check that
 * lib/product-overrides-store.ts already uses to block manual stock edits on
 * ERP-managed products, and that lib/warehouse-availability.ts uses to look up
 * real per-warehouse quantities. A product with `synced: false` has never been
 * touched by the ERP sync, so its `stock` is whatever was set at import time —
 * most commonly the nopCommerce `10000` placeholder present on ~80% of the
 * catalog, but any other unconfirmed value is equally untrustworthy.
 */
export type StockAlertRow = StockProduct;

export type StockAlertsResponse = {
    products: StockAlertRow[];
    total: number;
    /** Active products, variant parents left out: the same scope as the dashboard tile. */
    productCount: number;
    outCount: number;
    lowCount: number;
    /** Products without a GrinS link at or below the threshold; never in outCount or lowCount. */
    unlinkedLowCount: number;
    /** All active products without a GrinS link. */
    unconfirmedCount: number;
    page: number;
    limit: number;
    totalPages: number;
};

export async function fetchStockAlerts(params: {
    page: number;
    limit: number;
    threshold: number;
    search: string;
    filter: StockGroup;
    hideUnconfirmed: boolean;
    signal?: AbortSignal;
}): Promise<StockAlertsResponse> {
    const query = new URLSearchParams({
        page: String(params.page),
        limit: String(params.limit),
        threshold: String(params.threshold),
        q: params.search,
        filter: params.filter,
        hideUnconfirmed: String(params.hideUnconfirmed),
    });
    const res = await fetch(`/api/admin/stock-alerts?${query}`, { signal: params.signal });
    if (!res.ok) throw new Error(`Stock alerts request failed: ${res.status}`);
    return res.json() as Promise<StockAlertsResponse>;
}
