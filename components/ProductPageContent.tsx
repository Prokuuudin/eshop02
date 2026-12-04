'use client';
import { ProductGalleryBlock } from '@/components/ProductGalleryBlock';
import { ProductInfo } from '@/components/ProductInfo';
import { ProductNavigationLinks } from '@/components/ProductNavigationLinks';
import { ProductReviews } from '@/components/ProductReviews';
import { ProductBulkPricing } from '@/components/ProductBulkPricing';
import { ProductRelatedList } from '@/components/ProductRelatedList';
import { ProductBenefits } from '@/components/ProductBenefits';
import ProductRequestSection from '@/components/ProductRequestSection';
import ProductQuestionSection from '@/components/ProductQuestionSection';

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { JSX } from 'react';
import { Product } from '@/data/products';
import { useViewedProducts } from '@/lib/viewed-products-store';
import { brandSlug } from '@/lib/brand-slug';
import type { BrandManufacturerInfo } from '@/lib/brands-config';

import { useProductLocalization } from '@/hooks/useProductLocalization';

import { getMinimumOrderQuantity, getDisplayPrice } from '@/lib/customer-segmentation';
import { getInitialVariantSelection, getVariantGroups, pickVariantOffer } from '@/lib/product-variants';
import { GA4_READY_EVENT, trackViewItem } from '@/lib/analytics';

type Props = {
    product: Product;
    relatedProducts: Product[];
    oftenBoughtTogether: Product[];
    manufacturer?: BrandManufacturerInfo;
    distributor?: BrandManufacturerInfo;
    /** Shade (linked child id) to start with, from `?shade=`. */
    initialShadeId?: string;
};

export default function ProductPageContent({ product, relatedProducts, oftenBoughtTogether, manufacturer, distributor, initialShadeId }: Props): JSX.Element {
    const {
        t,
        language,
        localizedTitle,
        productDescription,
        productApplication,
        productWarnings,
        productFeatures,
    } = useProductLocalization(product);
    const priceLocale = language === 'ru' ? 'ru-RU' : language === 'lv' ? 'lv-LV' : 'en-US';
    const displayPrice = getDisplayPrice(product.price);
    const displayOldPrice = product.oldPrice ? getDisplayPrice(product.oldPrice) : undefined;
    const { addView, getRecentViews } = useViewedProducts();
    // The persisted store can already contain localStorage data during the first browser
    // render, while SSR always sees an empty store. Keep that render identical to the
    // server output and reveal the history immediately after hydration.
    const isClient = useSyncExternalStore(
        () => () => {},
        () => true,
        () => false
    );
    const recentViews = isClient ? getRecentViews(4) : [];
    const trackedProductRef = useRef<string | null>(null);

    // The chosen linked shade is sold under its own id, so its volume tiers are the ones shown
    // (the parent summary has none). The choice resets with the product or the requested shade.
    const shadeKey = `${product.id}:${initialShadeId ?? ''}`;
    const initialShade = useMemo(() => {
        const groups = getVariantGroups(product);
        return pickVariantOffer(product.variantOffers, groups, getInitialVariantSelection(groups, product.variantOffers, initialShadeId));
    }, [product, initialShadeId]);
    const [shadeChoice, setShadeChoice] = useState<{ key: string; offer?: Product } | null>(null);
    const shade = shadeChoice?.key === shadeKey ? shadeChoice.offer : initialShade;
    const handleShadeChange = useCallback((offer: Product | undefined) => setShadeChoice({ key: shadeKey, offer }), [shadeKey]);

    const minOrderQuantity = getMinimumOrderQuantity(product);
    const ratingCount = product.ratingCount ?? product.reviewCount ?? 0;

    // Track view
    useEffect(() => {
        addView(product);
    }, [product, addView]);

    useEffect(() => {
        const attempt = (): void => {
            if (trackedProductRef.current === product.id) return;
            if (trackViewItem({
                id: product.id,
                sku: product.sku,
                title: localizedTitle,
                brand: product.brand,
                category: product.category,
                price: displayPrice,
            })) {
                trackedProductRef.current = product.id;
            }
        };

        attempt();
        window.addEventListener(GA4_READY_EVENT, attempt);
        return () => window.removeEventListener(GA4_READY_EVENT, attempt);
    }, [displayPrice, localizedTitle, product.brand, product.category, product.id, product.sku]);

    // Формируем ссылки для категории и бренда
    const categoryUrl = product.category
        ? product.subcategory
            ? `/category/${encodeURIComponent(product.category)}?subcat=${encodeURIComponent(product.subcategory)}`
            : `/category/${encodeURIComponent(product.category)}`
        : '/catalog';
    const brandUrl = product.brand
        ? `/catalog?brand=${encodeURIComponent(brandSlug(product.brand))}`
        : '/catalog';

    // useState для фотопревью и видеопревью
    const demoVideos = product.demoVideo || [];
    const images =
        product.images && product.images.length > 0
            ? product.images
            : product.image
            ? [product.image]
            : [];

    return (
        <main className="w-full max-w-7xl mx-auto px-4 sm:px-6 py-8 text-foreground">
            <ProductNavigationLinks
                categoryUrl={categoryUrl}
                brandUrl={brandUrl}
                hasSubcategory={Boolean(product.subcategory)}
            />

            <div className="product-detail">
                <div className="product-detail__grid grid grid-cols-1 md:grid-cols-2 gap-8 mb-8">
                    {/* Левая колонка: галерея, дисклеймер, бенефиты, характеристики, производитель */}
                    <ProductGalleryBlock
                        product={product}
                        images={images}
                        demoVideos={demoVideos}
                        title={localizedTitle}
                        productDescription={productDescription}
                        productFeatures={productFeatures}
                        productApplication={productApplication}
                        productWarnings={productWarnings}
                        language={language}
                        manufacturer={manufacturer}
                        distributor={distributor}
                    />
                    {/* Правая колонка: вся остальная информация */}
                    <div className="contents md:flex md:flex-col md:gap-4">
                        <div className="order-2 md:order-none">
                            <ProductInfo
                                key={`${product.id}:${initialShadeId ?? ''}`}
                                product={product}
                                initialShadeId={initialShadeId}
                                onShadeChange={handleShadeChange}
                                localizedTitle={localizedTitle}
                                ratingCount={ratingCount}
                                displayPrice={displayPrice}
                                displayOldPrice={displayOldPrice}
                                priceLocale={priceLocale}
                                minOrderQuantity={minOrderQuantity}
                            />
                        </div>
                        <div className="order-5 md:order-none">
                            <ProductBenefits />
                        </div>
                    </div>
                </div>
                <ProductBulkPricing product={shade ?? product} />
                <ProductQuestionSection productName={localizedTitle} productId={product.id} />
                <ProductReviews productId={product.id} />
                <ProductRelatedList
                    title={t('product.relatedProducts')}
                    products={relatedProducts}
                />
                <ProductRelatedList
                    title={t('product.oftenBoughtTogether')}
                    products={oftenBoughtTogether}
                />
                <ProductRequestSection embedded />
                <ProductRelatedList
                    title={t('product.recentlyViewed')}
                    products={recentViews.filter((p) => p.id !== product.id)}
                />
            </div>
        </main>
    );
}
