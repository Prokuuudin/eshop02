import type { Product } from '@/data/products'
import { ERP_PRICE_LOCKED_OVERRIDE_FIELDS } from '@/lib/product-sellability'

export type ProductOverride = Partial<Omit<Product, 'id'>>

export function applyProductOverride(base: Product, override: ProductOverride | undefined): Product {
    if (!override) return base
    const {
        priceUnavailable: _unavailable,
        erpPriceMissing: _missing,
        manualPriceApproved: _approved,
        manualApprovedPrice: _approvedPrice,
        ...safeOverride
    } = override
    if (base.erpPriceMissing) {
        for (const field of ERP_PRICE_LOCKED_OVERRIDE_FIELDS) delete (safeOverride as Record<string, unknown>)[field]
    }
    return { ...base, ...safeOverride }
}

export function mergeProductsWithOverrides(
    products: Product[],
    overrides: Record<string, ProductOverride>,
): Product[] {
    return products.map((product) => applyProductOverride(product, overrides[product.id]))
}

export type ArchivedProductRecord = {
    id: string
    product: Product
    source: 'base' | 'custom'
    deletedAt: string
}
