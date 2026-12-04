import React, { useMemo, useState } from 'react';
import { ProductBrand } from '@/components/ProductBrand';
import { ProductTitle } from '@/components/ProductTitle';
import { ProductCodes } from '@/components/ProductCodes';
import { ProductBadges } from '@/components/ProductBadges';
import { ProductRating } from '@/components/ProductRating';
import { ProductPrices } from '@/components/ProductPrices';
import { ProductActions } from '@/components/ProductActions';
import { ProductVariantSelector } from '@/components/ProductVariantSelector';
import { Product, SelectedVariant } from '@/data/products';
import { getVariantGroups, getInitialVariantSelection, getLinkedVariantGroup, pickVariantOffer, sumPriceAdjustment } from '@/lib/product-variants';
import { getDisplayPrice, getMinimumOrderQuantity } from '@/lib/customer-segmentation';
import { stripBrandPrefix } from '@/lib/product-title';
import ProductCampaignOffers from './ProductCampaignOffers';
import { getProductCampaignPrice } from '@/lib/product-campaign-price';

interface ProductInfoProps {
    product: Product;
    localizedTitle: string;
    ratingCount: number;
    displayPrice: number;
    displayOldPrice?: number;
    priceLocale: string;
    minOrderQuantity: number;
    /** Linked shade (child id) to start with. */
    initialShadeId?: string;
    /** Reports the chosen linked shade (undefined = none), for page parts outside this block. */
    onShadeChange?: (offer: Product | undefined) => void;
}

export const ProductInfo: React.FC<ProductInfoProps> = ({
    product,
    localizedTitle,
    ratingCount,
    displayPrice,
    displayOldPrice,
    priceLocale,
    minOrderQuantity,
    initialShadeId,
    onShadeChange,
}) => {
    const variantGroups = useMemo(() => getVariantGroups(product), [product]);
    const linkedGroup = useMemo(() => getLinkedVariantGroup(variantGroups), [variantGroups]);
    const [selectedVariants, setSelectedVariants] = useState<SelectedVariant[]>(
        () => getInitialVariantSelection(getVariantGroups(product), product.variantOffers, initialShadeId)
    );
    // A linked shade is a stock product of its own: once chosen it replaces the parent in the codes,
    // price, stock and cart line (added by its own id, without a variant selection).
    const offer = linkedGroup ? pickVariantOffer(product.variantOffers, variantGroups, selectedVariants) : undefined;
    const effectiveProduct = useMemo<Product>(() => offer ? {
        ...offer,
        images: offer.images?.length ? offer.images : product.images,
        image: offer.image || product.image,
        description: product.description,
    } : product, [offer, product]);
    const handleVariantsChange = (next: SelectedVariant[]): void => {
        setSelectedVariants(next);
        if (linkedGroup) onShadeChange?.(pickVariantOffer(product.variantOffers, variantGroups, next));
    };
    const priceAdjustment = useMemo(() => sumPriceAdjustment(selectedVariants), [selectedVariants]);
    const basePrice = offer ? getDisplayPrice(offer.price) : displayPrice;
    const baseOldPrice = offer ? (offer.oldPrice ? getDisplayPrice(offer.oldPrice) : undefined) : displayOldPrice;
    const adjustedPrice = basePrice + priceAdjustment;
    const adjustedOldPrice = baseOldPrice !== undefined ? baseOldPrice + priceAdjustment : undefined;
    const campaignPrice = getProductCampaignPrice({ ...effectiveProduct, price: adjustedPrice, oldPrice: adjustedOldPrice });

    return (
        <div className="product-detail__info">
            <ProductBrand brand={product.brand} />
            <ProductTitle title={stripBrandPrefix(localizedTitle, product.brand)} />
            <ProductCodes sku={effectiveProduct.sku} barcode={effectiveProduct.barcode} />
            <ProductBadges badges={product.badges} />
            <ProductCampaignOffers product={effectiveProduct} />
            {ratingCount > 0 && <ProductRating rating={product.rating} count={ratingCount} />}
            {variantGroups && variantGroups.length > 0 && (
                <ProductVariantSelector
                    groups={variantGroups}
                    selected={selectedVariants}
                    onChange={handleVariantsChange}
                    offers={linkedGroup ? product.variantOffers ?? [] : undefined}
                />
            )}
            <ProductPrices
                price={campaignPrice.price}
                oldPrice={campaignPrice.oldPrice}
                priceLocale={priceLocale}
                stock={effectiveProduct.stock}
                notForSale={effectiveProduct.priceUnavailable === true}
                productId={effectiveProduct.id}
                productTitle={localizedTitle}
            />
            <ProductActions
                key={effectiveProduct.id}
                product={effectiveProduct}
                pageProduct={product}
                minOrderQuantity={offer ? getMinimumOrderQuantity(offer) : minOrderQuantity}
                displayPrice={adjustedPrice}
                selectedVariants={offer ? [] : selectedVariants}
            />
        </div>
    );
};
