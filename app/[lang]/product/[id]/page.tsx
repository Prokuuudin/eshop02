import React from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import ProductPageContent from '@/components/ProductPageContent';
import { getSiteUrl } from '@/lib/site-url';
import { localizePath, resolveLanguage } from '@/lib/i18n-routing';
import {
    getBoughtTogetherStorefrontProducts,
    getMergedProductById,
    getRelatedStorefrontProducts,
    getVariantChildRoute,
} from '@/lib/product-overrides-store';
import { getBrandsConfigFromStore } from '@/lib/brands-server-store';
import { brandSlug } from '@/lib/brand-slug';
import copurchaseData from '@/data/product-bought-together.json';
import { serializeJsonLd } from '@/lib/json-ld';
import { getServerUser } from '@/lib/server-auth';
import { redactProductPrices } from '@/lib/product-price-visibility';
import { getProductPublicReviews } from '@/lib/reviews-data-store';
import { buildPublicPageMetadata } from '@/lib/page-metadata';
import { translations, type Language } from '@/data/translations';

const COPURCHASE = copurchaseData as Record<string, string[]>;

type PageProps = {
    params: Promise<{
        lang: string;
        id: string;
    }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * A linked shade has no page of its own (link rule "URL ребёнка"): its URL opens the parent with
 * the shade chosen, and a child without a valid link is not found. Read from DB rows only.
 */
async function redirectVariantChild(productId: string, language: Language): Promise<void> {
    const route = await getVariantChildRoute(productId);
    if (route.kind === 'not_found') notFound();
    if (route.kind === 'shade') {
        redirect(localizePath(`/product/${encodeURIComponent(route.parentId)}?shade=${encodeURIComponent(productId)}`, language));
    }
}

const localizedProductText = (product: NonNullable<Awaited<ReturnType<typeof getMergedProductById>>>, language: string) => ({
    title: language === 'en'
        ? product.titleEn?.trim() || product.title
        : language === 'lv'
            ? product.titleLv?.trim() || product.title
            : product.title,
    description: language === 'en'
        ? product.technicalSpecs?.__descriptionEn?.trim() || product.description
        : language === 'lv'
            ? product.technicalSpecs?.__descriptionLv?.trim() || product.description
            : product.description,
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    const { id, lang } = await params;
    const language = resolveLanguage(lang);
    const product = await getMergedProductById(id);

    if (!product) notFound();
    await redirectVariantChild(product.id, language);

    const productPath = `/product/${product.id}`;
    // Search engines and link previews read these tags, so prices never reach them, for anyone.
    const publicText = redactProductPrices(product);
    const localized = localizedProductText(publicText, language);
    const metaTitle = language === 'ru' && publicText.metaTitle?.trim()
        ? publicText.metaTitle.trim()
        : `${localized.title} | Hairshop-Pro`;
    const metaDescription =
        (language === 'ru' ? publicText.metaDescription?.trim() : undefined)
        || localized.description?.trim()
        || `${product.brand} — ${localized.title}`;
    const openGraphImage = product.ogImage?.trim() || product.image;
    const openGraphAlt = publicText.ogAlt?.trim() || localized.title;

    return buildPublicPageMetadata({
        language,
        path: productPath,
        title: metaTitle,
        description: metaDescription,
        image: { url: openGraphImage || '/placeholder.png', alt: openGraphAlt },
    });
}

export default async function ProductPage({ params, searchParams }: PageProps): Promise<React.ReactElement> {
    const { id, lang } = await params;
    const language = resolveLanguage(lang);
    const t = translations[language];
    const product = await getMergedProductById(id);
    if (!product) notFound();
    await redirectVariantChild(product.id, language);
    const { shade } = await searchParams;

    const [serverUser, approvedReviews, brandsConfig, relatedProducts, oftenBoughtTogether] = await Promise.all([
        getServerUser(),
        getProductPublicReviews(product.id),
        getBrandsConfigFromStore(),
        getRelatedStorefrontProducts(product),
        getBoughtTogetherStorefrontProducts(product, COPURCHASE[product.id] ?? []),
    ]);
    const canSeePrices = Boolean(serverUser);

    const productBrandSlug = brandSlug(product.brand);
    const productBrandLower = product.brand.toLowerCase();
    const brand = brandsConfig.brands.find(
        (b) =>
            b.id === productBrandSlug ||
            b.name.toLowerCase() === productBrandLower ||
            productBrandSlug.startsWith(b.id + '-') ||
            productBrandLower.startsWith(b.name.toLowerCase() + ' ')
    );
    const manufacturer = brand?.manufacturer;
    const distributor = brand?.distributor;

    const siteUrl = getSiteUrl();
    const productUrl = `${siteUrl}${localizePath(`/product/${product.id}`, language)}`;
    // The structured data below is for search engines: its only price is the Offer for signed-in users.
    const localized = localizedProductText(redactProductPrices(product), language);
    const reviewCount = approvedReviews.length;
    const averageRating = reviewCount > 0
        ? approvedReviews.reduce((total, review) => total + review.rating, 0) / reviewCount
        : 0;
    const absoluteImage = (image: string): string => /^https?:\/\//i.test(image) ? image : `${siteUrl}${image}`;

    const productSchema = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        '@id': `${productUrl}#product`,
        name: localized.title,
        image: (product.images?.length ? product.images : product.image ? [product.image] : []).map(absoluteImage),
        description: localized.description?.trim() || `${product.brand} — ${localized.title}`,
        sku: product.sku || product.id,
        ...(product.barcode ? { gtin: product.barcode } : {}),
        brand: {
            '@type': 'Brand',
            name: product.brand,
        },
        // No Offer for a product without a valid B2B price: its kept local price is not a
        // current offer (same representation as the guest view, which has no Offer either).
        ...(canSeePrices && !product.priceUnavailable ? {
            offers: {
                '@type': 'Offer',
                url: productUrl,
                priceCurrency: 'EUR',
                price: product.price.toFixed(2),
                itemCondition: 'https://schema.org/NewCondition',
                availability:
                    product.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
                seller: { '@id': `${siteUrl}/#organization` },
            },
        } : {}),
        ...(reviewCount > 0 ? {
            aggregateRating: {
                '@type': 'AggregateRating',
                ratingValue: Number(averageRating.toFixed(2)),
                reviewCount,
            },
            review: approvedReviews.map((review) => ({
                '@type': 'Review',
                author: { '@type': 'Person', name: review.author },
                datePublished: review.createdAt,
                name: review.title,
                reviewBody: review.text,
                reviewRating: { '@type': 'Rating', ratingValue: review.rating, bestRating: 5, worstRating: 1 },
            })),
        } : {}),
    };

    const visibleProduct = canSeePrices ? product : redactProductPrices(product);
    const visibleRelated = canSeePrices ? relatedProducts : redactProductPrices(relatedProducts);
    const visibleBoughtTogether = canSeePrices ? oftenBoughtTogether : redactProductPrices(oftenBoughtTogether);

    const breadcrumbSchema = {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
            { '@type': 'ListItem', position: 1, name: t['nav.home'] ?? 'Home', item: `${siteUrl}${localizePath('/', language)}` },
            { '@type': 'ListItem', position: 2, name: t['nav.catalog'] ?? 'Catalog', item: `${siteUrl}${localizePath('/catalog', language)}` },
            { '@type': 'ListItem', position: 3, name: localized.title, item: productUrl },
        ],
    };

    return (
        <>
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: serializeJsonLd(productSchema) }}
            />
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbSchema) }}
            />
            <ProductPageContent
                product={visibleProduct}
                relatedProducts={visibleRelated}
                oftenBoughtTogether={visibleBoughtTogether}
                manufacturer={manufacturer}
                distributor={distributor}
                initialShadeId={typeof shade === 'string' ? shade : undefined}
            />
        </>
    );
}

export const viewport = {
    width: 'device-width',
    initialScale: 1,
};
