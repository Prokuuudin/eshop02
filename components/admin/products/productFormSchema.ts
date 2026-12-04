import * as z from 'zod';

export const LANGUAGES = ['ru', 'en', 'lv'] as const;
export type Language = typeof LANGUAGES[number];

type Localize = (ru: string, en: string, lv: string) => string;

// The inferred Zod object type is intentionally preserved for AddProductFormValues.
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
export const createAddProductSchema = (l: Localize) => z.object({
  // Идентификация
  id: z.string().min(1, l('ID обязателен', 'ID is required', 'ID ir obligāts')),
  sku: z.string().optional(),
  barcode: z.string().optional(),

  // Классификация
  brand: z.string().min(1, l('Бренд обязателен', 'Brand is required', 'Zīmols ir obligāts')),
  category: z.string().min(1, l('Категория обязательна', 'Category is required', 'Kategorija ir obligāta')),
  // Видимость на витрине: active/hidden ↔ Product.isActive (см. lib/product-form-mapping.ts)
  status: z.enum(['active', 'hidden']),

  // Названия (мультиязычные)
  title: z.string().min(1, l('Название RU обязательно', 'RU title is required', 'RU nosaukums ir obligāts')),
  titleEn: z.string().optional(),
  titleLv: z.string().optional(),

  // Описание и назначение (EN/LV-переводы описания хранятся в technicalSpecs.__descriptionEn/Lv,
  // в форме — отдельные поля, см. lib/product-form-mapping.ts)
  description: z.string().optional(),
  descriptionEn: z.string().optional(),
  descriptionLv: z.string().optional(),
  // Состав (INCI, один на все языки) — хранится в technicalSpecs под ключом-лейблом
  // ("INGREDIENTS"/"Sastāvs"/...), в форме отдельное поле; ingredientsKey сохраняет
  // исходный ключ при round-trip, см. lib/product-form-mapping.ts
  ingredients: z.string().optional(),
  ingredientsKey: z.string().optional(),
  // Применение и предостережения (табы на странице товара) — колонок в БД нет,
  // хранятся в technicalSpecs.__application/__warnings (+ *En/*Lv переводы)
  application: z.string().optional(),
  applicationEn: z.string().optional(),
  applicationLv: z.string().optional(),
  warnings: z.string().optional(),
  warningsEn: z.string().optional(),
  warningsLv: z.string().optional(),

  // Цена
  price: z.number().min(0, l('Цена обязательна', 'Price is required', 'Cena ir obligāta')),
  oldPrice: z.number().min(0).optional(),

  // Оптовые цены (структура совпадает с Product.bulkPricingTiers)
  bulkPricingTiers: z.array(
    z.object({ quantity: z.number().min(1), pricePerUnit: z.number().min(0) })
  ),

  // Склад
  stock: z.number().min(0),
  minOrder: z.number().min(1),

  // Медиа
  image: z.string().optional(),
  images: z.array(z.string()),

  // Бейджи (совпадает с Product.BadgeType)
  badges: z.array(z.enum(['new', 'sale', 'bestseller'])),

  // Технические характеристики (ключ-значение, как в Product.technicalSpecs)
  technicalSpecs: z.array(z.object({ key: z.string(), value: z.string() })),

  // Служебные __-ключи technicalSpecs (кроме вариантов и переводов описания) —
  // проносятся через форму нетронутыми, в списке характеристик не показываются
  reservedTechSpecs: z.record(z.string(), z.string()).optional(),

  // Варианты товара (цвет/комплектация) — на диске хранятся внутри technicalSpecs.__variantGroupsJson,
  // в форме отдельное поле, см. lib/product-form-mapping.ts
  variantGroups: z.array(z.object({
    name: z.string().min(1, l('Название группы обязательно', 'Group name is required', 'Grupas nosaukums ir obligāts')),
    required: z.boolean(),
    displayType: z.literal('imageSquares').optional().catch(undefined),
    options: z.array(z.object({
      value: z.string().min(1, l('Значение обязательно', 'Value is required', 'Vērtība ir obligāta')),
      priceAdjustment: z.number().optional().catch(undefined),
      image: z.string().optional(),
      preselected: z.boolean().optional(),
      // id складского товара-«ребёнка» (привязанная группа, привязка по SKU в редакторе вариантов)
      productId: z.string().optional(),
    })),
  })),

  // Совместимость (как Product.compatibleEquipment)
  compatibleEquipment: z.array(z.string()),

  // Сертификаты
  certificates: z.array(z.string()),

  // Связанные товары
  relatedProductIds: z.array(z.string()),
  oftenBoughtTogether: z.array(z.string()),

  // Демовидео
  demoVideo: z.array(z.object({ src: z.string(), poster: z.string().optional() })),

  // SEO
  metaTitle: z.string().optional(),
  metaDescription: z.string().optional(),
  ogImage: z.string().optional(),
  ogAlt: z.string().optional(),

  // Производитель
  manufacturerName: z.string().optional(),
  manufacturerAddress: z.string().optional(),
  manufacturerEmail: z.string().optional(),

  // Дистрибьютор
  distributorName: z.object({ ru: z.string(), en: z.string(), lv: z.string() }).optional(),
  distributorAddress: z.object({ ru: z.string(), en: z.string(), lv: z.string() }).optional(),
  distributorEmail: z.string().optional(),

  // Бонусы
  bonusRate: z.number().optional(),

  // Рейтинг (для ручного задания при импорте)
  rating: z.number().min(0).max(5).optional(),

  // Характеристики-карточки (feature1-4, мультиязычные)
  feature1: z.string().optional(),
  feature1En: z.string().optional(),
  feature1Lv: z.string().optional(),
  feature2: z.string().optional(),
  feature2En: z.string().optional(),
  feature2Lv: z.string().optional(),
  feature3: z.string().optional(),
  feature3En: z.string().optional(),
  feature3Lv: z.string().optional(),
  feature4: z.string().optional(),
  feature4En: z.string().optional(),
  feature4Lv: z.string().optional(),
});

export type AddProductFormValues = z.infer<ReturnType<typeof createAddProductSchema>>;
