// Fix: Define missing types for badges and category
export type BadgeType = 'sale' | 'bestseller' | 'new';
export type CategoryType = 'hair' | 'face' | 'body' | 'nails' | 'equipment';

export interface VariantOption {
  value: string            // код как в исходнике: "A-11", "111", "WHITE" — не переводим, не маппим на hex
  priceAdjustment?: number // gross € (×1.21), тот же базис НДС, что и Product.price
  image?: string           // URL картинки опции (свотч ImageSquares или фото товара в этом варианте)
  preselected?: boolean    // IsPreSelected из nopCommerce — выбирается по умолчанию
  productId?: string       // id складского товара-«ребёнка», продаваемого под этой опцией (связанная группа)
}

export interface VariantGroup {
  name: string              // как в исходнике: "Krāsu numurs", "Izmērs"...
  required: boolean
  displayType?: 'imageSquares' // nopCommerce ctrl=45 — грид плиток с картинками; отсутствует = dropdown
  options: VariantOption[]
}

export interface SelectedVariant {
  groupName: string
  value: string
  priceAdjustment?: number
}

export interface Product {
    barcode?: string // Штрихкод товара
  id: string
  titleKey?: string
  title: string
  titleEn?: string
  titleLv?: string
  description?: string
  brand: string
  price: number
  oldPrice?: number
  campaignOffers?: Array<{ id: string; discountPercent: number; minOrderAmount: number; name?: string; showOldPrice?: boolean }>
  /** "Second item −X%" badges; the discount itself is computed for the cart on the server. */
  secondItemOffers?: Array<{ id: string; discountPercent: number; minOrderAmount: number; name?: string }>
  /** "Buy X, get Y free" badges; the free units are computed for the cart on the server. */
  giftOffers?: Array<{ id: string; giftMechanic: 'cheapest' | 'same_product'; buyQuantity: number; getQuantity: number; minOrderAmount: number; name?: string }>
  rating: number // 0-5
  ratingCount?: number
  reviewCount?: number
  image?: string // для обратной совместимости
  images?: string[]
  metaTitle?: string
  metaDescription?: string
  ogImage?: string
  ogAlt?: string
  badges?: BadgeType[]
  category: CategoryType
  stock: number
  createdAt?: Date
  updatedAt?: Date
  revision?: number
  // Видимость на витрине (колонка Neon, default true). Витрина фильтрует isActive=true
  // на уровне SQL; в объекте поле нужно админке для тумблера «активен/скрыт».
  isActive?: boolean
  // ERP-привязанный товар без действующей B2B-цены в ERP (и без ручного одобрения):
  // цена скрыта, товар не продаётся. См. lib/product-sellability.ts.
  priceUnavailable?: boolean
  // Только для админки (витрина их вырезает): состояние ERP-цены и ручного одобрения.
  erpPriceMissing?: boolean
  manualPriceApproved?: boolean
  manualApprovedPrice?: number
  relatedProductIds?: string[] // Similar products
  oftenBoughtTogether?: string[] // Frequently bought together
  minOrderQuantities?: Record<string, number>
  // B2B fields (optional, don't break existing retail products)
  sku?: string // Product article number
  unitOfMeasure?: string // шт, л, кг, etc
  technicalSpecs?: Record<string, string> // Technical characteristics
  certificates?: string[] // URLs to certificate PDFs
  packagingSize?: number // Units per package
  compatibleEquipment?: string[] // Equipment compatibility
  bulkPricingTiers?: Array<{ quantity: number; pricePerUnit: number }> // Volume discounts
  /** Складские товары-дети привязанных опций варианта (только для карточки родителя). */
  variantOffers?: Product[]
  /**
   * URL к демонстрационному видео (mp4, webm и т.д.)
   * demoVideo: { src: string; poster?: string }[]
   */
  demoVideo?: {
    src: string;
    poster?: string;
  }[];
  manufacturerName?: string
  manufacturerAddress?: string
  manufacturerEmail?: string
  bonusRate?: number // Bonus points earned per unit purchased
  distributorName?: { ru: string; en: string; lv: string }
  distributorAddress?: { ru: string; en: string; lv: string }
  distributorEmail?: string
  // Характеристики-карточки (отображаются на странице товара в блоке features)
  feature1?: string
  feature1En?: string
  feature1Lv?: string
  feature2?: string
  feature2En?: string
  feature2Lv?: string
  feature3?: string
  feature3En?: string
  feature3Lv?: string
  feature4?: string
  feature4En?: string
  feature4Lv?: string
  // Краткие характеристики (объём, тип, страна) для блока spec на странице товара
  specVolume?: string
  specType?: string
  specCountry?: string
  // Слаг сабкатегории витрины (data/categories.ts). Не колонка БД — приклеивается
  // сервером из data/product-subcategories.json (см. scripts/generate-product-subcategories.ts)
  subcategory?: string
}

export const isProductOnSale = (product: Product): boolean => {
  return !!product.campaignOffers?.length || !!product.badges?.includes('sale') || (!!product.oldPrice && product.oldPrice > product.price)
}
