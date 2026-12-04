# Варианты-товары (VariantOption.productId) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Одна публичная карточка с выбором оттенка, где каждый оттенок — существующая складская карточка (свои SKU, EAN, цена, остаток, корзина, заказ, резерв), без изменения схемы БД.

**Architecture:** Опция существующего механизма вариантов (`technicalSpecs.__variantGroupsJson`) получает необязательный `productId` дочерней карточки. Дочерняя карточка хранит обратную ссылку `technicalSpecs.__variantParentId` (служебный ключ, пишет только сервер). Связь действительна, только если обе стороны совпадают. Ребёнок — обычный активный `Product`, поэтому корзина, цены, резерв, заказ и GrinS-синк работают без изменений; новое — только скрытие детей с витрины, сводка цены/остатка у родителя, запрет покупки родителя и выбор оттенка на странице товара.

**Tech Stack:** Next.js (App Router, версия проекта — перед правкой `page.tsx` прочитать `node_modules/next/dist/docs/` про `redirect`), React, TypeScript, Prisma/PostgreSQL, Zod, Vitest, Playwright.

**Spec:** требования владельца от 2026-12-04 (одна карточка J.MAKI с оттенками; 61 существующая позиция GrinS; без схемы; обратная совместимость); диагностика от 2026-12-04 хранится вне репозитория. Таблица соответствий оттенков хранится вне репозитория (содержит B2B-цены).

## Global Constraints

- Схема Prisma и миграции не меняются. Индексы не добавляются.
- Старые варианты (опции без `productId`) ведут себя побайтно как сейчас: селектор, `priceAdjustment`, `lineKey`, снимок заказа, редактор.
- Родитель с привязанными опциями не продаётся сам: ни корзина, ни checkout (серверная проверка в `getCatalogPrices`).
- Ребёнок продаётся только при действительной двусторонней связи с активным неудалённым родителем.
- Цены детей проходят через `redactProductPrices` так же, как цены обычных товаров; гость не получает ни одной цены ни в HTML, ни в JSON, ни в JSON-LD.
- `__variantParentId` пишет только сервер (сохранение родителя); входящие правки `technicalSpecs` любого товара не могут его установить, изменить или удалить.
- Поля остатка детей (`stock`, `grinsStock*`) не трогаются ни кодом, ни переносом: их ведёт stock-ledger.
- Существующие карточки других красок (KALLOS, CHI, SINTESIS, DANDY и др.) не переделываются.
- В репозиторий не попадают B2B-цены, реальные данные клиентов, хосты; фикстуры синтетические.
- Без новых зависимостей. Код и коммиты — английский; BEM + shadcn в UI.

## Правила связи (решения, общие для всех задач)

| Правило | Значение |
|---|---|
| Привязанная группа | группа, где хотя бы у одной опции есть `productId` |
| Ограничение | у родителя ровно одна группа, и она привязанная; все её опции имеют `productId`; `required: true`; `priceAdjustment` запрещён |
| Уникальность | `productId` уникален внутри родителя; ребёнок не может быть родителем, самим родителем или ребёнком другого родителя |
| Ребёнок при привязке | существует, `isDeleted = false`; `isActive` может быть `false` (подготовка до запуска) |
| Действительная связь | `parent.isActive && !parent.isDeleted && option.productId === child.id && child.__variantParentId === parent.id` |
| Сводка родителя на витрине | `price` = минимальная цена среди продаваемых детей; `oldPrice` убирается; `stock` = сумма остатков продаваемых детей; `priceUnavailable = true`, если продаваемых детей нет; `sku`/`barcode` родителя не показываются |
| Порядок опций | как в JSON родителя (задаёт админ) |
| Отвязка | при сохранении родителя без опции с ребёнком у ребёнка удаляется `__variantParentId` |
| Архив/удаление родителя | метки детей не снимаются (восстановление вернёт связь); дети остаются скрытыми и непродаваемыми |
| URL ребёнка | `/product/<childId>` → редирект на `/product/<parentId>?shade=<childId>`; при недействительной связи — 404 |
| Атомарность | связи пишутся в той же транзакции, что и родитель: блокировка детей `SELECT … FOR UPDATE` (по возрастанию id), затем один bulk-UPDATE привязки и один bulk-UPDATE отвязки (число запросов не зависит от числа опций — укладываемся в таймаут транзакции 5 с); любая ошибка откатывает и родителя, и все метки |
| Один родитель | ребёнок с меткой другого родителя (прочитанной под блокировкой) → 409; параллельные сохранения двух родителей с одним ребёнком: успешно ровно одно |
| Скрытость | скрытие определяется только меткой ребёнка, не состоянием родителя: выключение/архив родителя оставляет детей скрытыми (и непродаваемыми) |
| Резерв | резерв и списание остатка — только по id ребёнка; родитель никогда не попадает в `StockAllocation`, его `stock`/`grinsStock` не меняются заказами |
| Источник связи | связь читается только из строк БД (`technicalSpecs`), не из CMS-override (`product-overrides`) |
| Импорты | GrinS (FULL/prices-only/stock-only, ledger) не пишет `technicalSpecs`; синк новых товаров hairshop.lv только создаёт и пропускает существующий id/SKU/EAN; legacy-скрипты `scripts/migrate-product-variants.ts` и `scripts/restore-variant-groups.ts` пропускают товары, чей текущий `__variantGroupsJson` содержит `"productId"` |

## Review Focus

- Гость открывает родителя: в ответе нет `price`/`oldPrice`/`bulkPricingTiers`/`campaignOffers` ни у родителя, ни в `variantOffers` — тест в Task 4 (`guest-price-leak`).
- Клиент вручную шлёт в checkout id родителя или id ребёнка, отвязанного/с неактивным родителем — `ProductUnavailableError`, без резерва — тест в Task 3.
- Старый товар с вариантами без `productId` (например, 61 текстовая опция) сохраняется, покупается и попадает в заказ как раньше — тесты в Task 1 и Task 3.
- Админ правит ребёнка обычной формой (в форме старый `reservedTechSpecs`): метка `__variantParentId` сохраняется, не теряется и не подменяется — тест в Task 2.
- Родитель с 61 опцией укладывается в лимит `technicalSpecs` 10 000 символов на значение (`lib/product-mutation-schema.ts:33`): опции без `image`, label до ~45 символов — тест в Task 2 на фикстуре из 61 синтетической опции с UUID.

---

### Task 1: Модель связи и чистые правила

**Files:**
- Modify: `data/products.ts:5-23` (типы), `lib/product-variants.ts`
- Test: `lib/product-variants.test.ts`

**Interfaces:**
- Produces:
  - `VariantOption.productId?: string`; `Product.variantOffers?: Product[]`
  - `export const VARIANT_PARENT_KEY = '__variantParentId'`
  - `getLinkedVariantGroup(groups: VariantGroup[] | undefined): VariantGroup | undefined`
  - `isVariantParent(product: { technicalSpecs?: Record<string, string> | null }): boolean`
  - `getVariantParentId(product: { technicalSpecs?: Record<string, string> | null }): string | undefined`
  - `getLinkedChildIds(groups: VariantGroup[] | undefined): string[]`
  - `validateLinkedVariantGroups(groups: VariantGroup[], selfId: string): LinkedVariantError[]`, где `type LinkedVariantError = 'mixed_groups' | 'partial_links' | 'not_required' | 'price_adjustment' | 'duplicate_child' | 'self_link'`
  - `isValidVariantLink(parent: { id: string; isActive: boolean; isDeleted: boolean; technicalSpecs: unknown }, child: { id: string; technicalSpecs: unknown }): boolean`
  - `pickVariantOffer(offers: Product[] | undefined, groups: VariantGroup[] | undefined, selected: SelectedVariant[]): Product | undefined`

- [ ] **Step 1: Failing tests** в `lib/product-variants.test.ts`:
  - `validateLinkedVariantGroups` → `[]` для группы из 2 опций с разными `productId`, `required: true`; → `['partial_links']`, если у одной опции нет `productId`; → `['mixed_groups']` при второй группе; → `['not_required']`, `['price_adjustment']`, `['duplicate_child']`, `['self_link']` для соответствующих случаев; → `[]` для старой группы без `productId` (обратная совместимость).
  - `isValidVariantLink` → `true` только при всех четырёх условиях таблицы; `false` при `parent.isActive = false`, при отсутствии опции, при `__variantParentId` другого родителя, при битом JSON групп.
  - `pickVariantOffer` возвращает offer с `id === option.productId` выбранной опции; `undefined` без выбора и для старых групп.
  - `resolveSelectedVariants` для старых групп даёт прежний результат (существующие тесты не меняются).
- [ ] **Step 2:** `npx vitest run lib/product-variants.test.ts` → FAIL (функции не определены).
- [ ] **Step 3:** Реализовать в `lib/product-variants.ts`; `technicalSpecs: unknown` разбирать тем же способом, что `resolveSelectedVariants` (строка 46).
- [ ] **Step 4:** тот же запуск → PASS; `npx tsc --noEmit` → без ошибок.
- [ ] **Step 5:** Commit `feat(variants): model optional linked product per variant option`.

### Task 2: Сохранение родителя, метки детей, админка с привязкой по SKU

**Files:**
- Modify: `lib/product-mutation.ts` (`applyProductChanges`, новый `syncVariantChildLinks`), `app/api/admin/products/route.ts:93-112` (POST вызывает `syncVariantChildLinks`), `app/api/admin/products/search/route.ts` (параметр `skus`), `components/admin/products/productFormSchema.ts:75-84` (`productId: z.string().optional()`), `lib/product-form-mapping.ts`, `components/admin/products/ProductVariantGroupsFields.tsx`
- Test: `lib/product-mutation.test.ts` (создать, если нет; иначе дополнить), `app/api/admin/products/route.test.ts`, `lib/product-form-mapping.test.ts`, `tests/integration/variant-links-postgres.integration.test.ts` (создать по образцу `account-merge-postgres.integration.test.ts`: реальный PostgreSQL, включается только при `ALLOW_VARIANT_DB_TESTS=isolated-postgres`, иначе `describe.skip`), `lib/sync/upsert-products.test.ts`, `lib/sync/hairshop-new-product-sync.test.ts`, `scripts/migrate-product-variants.ts`, `scripts/restore-variant-groups.ts`, `.github/workflows/quality.yml` (job `account-merge-postgres`: добавить env `ALLOW_VARIANT_DB_TESTS: isolated-postgres` и новые файлы в команду vitest)

**Interfaces:**
- Consumes: Task 1 (`validateLinkedVariantGroups`, `getLinkedChildIds`, `VARIANT_PARENT_KEY`).
- Produces:
  - `syncVariantChildLinks(tx: ExtendedTransactionClient, parentId: string, previousChildIds: string[], nextGroups: VariantGroup[]): Promise<void>` — бросает `ProductMutationError(code, 400 | 409)` с `code` из `LinkedVariantError` либо `'child_not_found'` (400), `'child_is_parent'` (400), `'child_linked_elsewhere'` (409).
  - `GET /api/admin/products/search?skus=A,B,...` (до 100, точное совпадение `sku` без учёта регистра) → `{ products: [{ id, title, sku, isActive, stock, variantParentId }] }`.

- [ ] **Step 1: Failing tests:**
  - `applyProductChanges` с группой из 2 привязанных опций ставит детям `__variantParentId = parentId` и увеличивает их `revision`; повторное сохранение без одной опции снимает метку у отвязанного ребёнка; ошибки правил Task 1 → 400 без записи.
  - ребёнок, привязанный к другому родителю → 409 `child_linked_elsewhere`; несуществующий/удалённый → 400.
  - правка любого товара с входящим `technicalSpecs.__variantParentId` (установка, подмена, удаление) не меняет сохранённое значение.
  - сохранение старого товара с текстовыми вариантами не вызывает запросов к детям и даёт прежний результат.
  - родитель с 61 синтетической опцией (`value` ≤ 45 символов, UUID в `productId`, без `image`) проходит `updateProductRequestSchema`.
  - `product-form-mapping`: `productId` переживает round-trip форма → БД → форма.
  - search `?skus=` возвращает точные совпадения и `variantParentId`; требует `catalog.update` как остальной роут.
  - (postgres) атомарность: сохранение, где один из детей занят другим родителем, → 409, у родителя прежние группы и `revision`, ни у одного ребёнка метка не изменилась.
  - (postgres) два параллельных сохранения разных родителей с общим ребёнком → ровно одно успешно, второе 409; после — ребёнок ровно в одном родителе.
  - сохранение родителя с 61 опцией выполняет фиксированное число запросов к детям (блокировка + ≤ 2 UPDATE), проверка через счётчик запросов мока или лог Prisma.
  - импорты: `buildUpsertQuery` (`lib/sync/upsert-products.ts`) не содержит `technicalSpecs`; план синка новых товаров hairshop.lv для существующего `nop390-<id>` с привязанной группой даёт `alreadyExists`, не `wouldCreate`; SQL обоих legacy-скриптов содержит условие пропуска привязанных групп.
- [ ] **Step 2:** `npx vitest run lib/product-mutation.test.ts app/api/admin/products lib/product-form-mapping.test.ts` и локально на Docker Postgres (`postgres:17-alpine`, `npx prisma db push --url`): `ALLOW_VARIANT_DB_TESTS=isolated-postgres DATABASE_URL=<loopback> npx vitest run --config vitest.integration.config.ts tests/integration/variant-links-postgres.integration.test.ts` → FAIL.
- [ ] **Step 3:** Реализация:
  - в `applyProductChanges` до `mapProductToDbCreate`: значение `VARIANT_PARENT_KEY` берётся из текущей строки (входящее игнорируется); после `updateMany` — `syncVariantChildLinks(tx, id, getLinkedChildIds(старые группы), новые группы)`.
  - `syncVariantChildLinks`: raw `SELECT id, "isDeleted", "technicalSpecs" FROM "Product" WHERE id = ANY($1) ORDER BY id FOR UPDATE` по объединению старых и новых детей; проверки правил; затем `UPDATE … SET "technicalSpecs" = COALESCE("technicalSpecs", '{}'::jsonb) || jsonb_build_object('__variantParentId', $parent), revision = revision + 1 WHERE id = ANY($new)` и `UPDATE … SET "technicalSpecs" = "technicalSpecs" - '__variantParentId', revision = revision + 1 WHERE id = ANY($removed) AND "technicalSpecs"->>'__variantParentId' = $parent`. Stock-поля не затрагиваются.
  - legacy-скрипты `scripts/migrate-product-variants.ts`, `scripts/restore-variant-groups.ts`: в их `UPDATE` добавить `AND COALESCE("technicalSpecs"->>'__variantGroupsJson', '') NOT LIKE '%"productId"%'`.
  - `ProductVariantGroupsFields`: в привязанной группе у каждой опции поле SKU с подтверждением (название, остаток, активность ребёнка); кнопка «Добавить по SKU»: textarea, строки `SKU<TAB или ;>Название оттенка`, разрешение через `?skus=`, ненайденные/занятые SKU показываются списком и не добавляются. Поле «Надбавка» для привязанной группы скрыто. Компоненты shadcn (`Textarea`, `Input`, `Button`), классы BEM `variant-groups__…`.
- [ ] **Step 4:** те же команды → PASS; `npx tsc --noEmit`; `npx eslint` на изменённых файлах.
- [ ] **Step 5:** Commit `feat(admin): link variant options to stock products by SKU`.

### Task 3: Сервер — кто продаётся

**Files:**
- Modify: `lib/server-pricing.ts:79-114` (`getCatalogPrices`)
- Test: `lib/server-pricing.test.ts` (дополнить), `app/api/orders/route.test.ts` (дополнить)

**Interfaces:**
- Consumes: Task 1 (`isVariantParent`, `getVariantParentId`, `isValidVariantLink`).
- Produces: `getCatalogPrices` не возвращает родителя с привязанной группой и ребёнка без действительной связи; остальное без изменений. Все пути цены/заказа (`resolveLineItems`, `recomputeOrderPricing`, checkout, повтор заказа) наследуют это без правок.

- [ ] **Step 1: Failing tests:**
  - id родителя в checkout → `ProductUnavailableError([parentId])`, заказ не создан, резерва нет.
  - ребёнок с действительной связью → цена ребёнка; в снимке заказа `sku` ребёнка, `selectedVariants: []`.
  - ребёнок при неактивном родителе / без опции у родителя / с меткой другого родителя → `ProductUnavailableError`.
  - старый товар с текстовой опцией и `priceAdjustment` → цена и снимок как раньше.
  - (`tests/integration/variant-checkout-postgres.integration.test.ts`, тот же gated-шаблон и CI-job) заказ на ребёнка: `StockAllocation`/изменение остатка только у ребёнка; у родителя `stock`, `grinsStock` и строки резерва не изменились; заказ на родителя отклонён без единой строки резерва.
- [ ] **Step 2:** `npx vitest run lib/server-pricing.test.ts app/api/orders/route.test.ts` и gated-прогон `tests/integration/variant-checkout-postgres.integration.test.ts` на Docker Postgres → FAIL.
- [ ] **Step 3:** В `getCatalogPrices` добавить `technicalSpecs` в `select`; родителей пропускать; для детей одним запросом загрузить родителей (`id, isActive, isDeleted, technicalSpecs`) и пропускать детей, для которых `isValidVariantLink` ложно.
- [ ] **Step 4:** те же команды → PASS.
- [ ] **Step 5:** Commit `fix(checkout): sell variant children only through a valid parent link`.

### Task 4: Витрина — скрытие детей и сводка родителя

**Files:**
- Modify: `lib/product-overrides-store.ts` (`getDbProductsPaginated` без `ids`, `getStorefrontFacetProducts`, `getPublicProductSitemapRows`, `getRelatedStorefrontProducts`, `getBoughtTogetherStorefrontProducts`, `getMergedProductsByIds`, `getMergedProductById`, `normalizeStorefrontRows`), `lib/storefront-cache.ts` (bestsellers, sale), `lib/catalog-service.ts:139-153` (`searchCatalog`)
- Test: `tests/integration/variant-storefront.integration.test.ts` (создать по образцу `guest-price-leak.integration.test.ts` — PGlite, самодостаточный), `tests/integration/guest-price-leak.integration.test.ts` (дополнить)

**Interfaces:**
- Consumes: Task 1, Task 3.
- Produces:
  - `getVariantChildIds(): Promise<string[]>` — React `cache()`, запрос `SELECT id FROM "Product" WHERE "isDeleted" = false AND jsonb_exists("technicalSpecs", '__variantParentId')`.
  - `attachVariantSummary(products: Product[], options: { withOffers: boolean }): Promise<Product[]>` — для родителей грузит детей (`STOREFRONT_WHERE` + `isValidVariantLink`), нормализует тем же `normalizeStorefrontRows`, применяет сводку из таблицы правил; при `withOffers` кладёт детей в `variantOffers`.
  - Исключение детей: `NOT: { id: { in: childIds } }` во всех списочных запросах; в `searchCatalog` — `AND NOT jsonb_exists("technicalSpecs", '__variantParentId')`.
  - `getDbProductsPaginated({ ids })` (обновление корзины, `/api/products?ids=`) детей **не** исключает.

- [ ] **Step 1: Failing tests** (синтетические родитель + 2 ребёнка + старый товар с вариантами):
  - дети отсутствуют в списке каталога, индексе поиска, sitemap, похожих, «покупают вместе», бестселлерах; родитель присутствует.
  - `/api/products?ids=<child>` возвращает ребёнка.
  - сводка: `price` = минимум продаваемых детей, `stock` = сумма; ребёнок с `erpPriceMissing` без одобрения не участвует; нет продаваемых → `priceUnavailable: true`, `stock: 0`.
  - `getMergedProductById(parent)` содержит `variantOffers`; после `redactProductPrices` ни в родителе, ни в `variantOffers` нет `price`, `oldPrice`, `bulkPricingTiers`, `campaignOffers`, `bonusRate`.
  - старый товар с вариантами: ответ витрины идентичен ответу до изменения.
  - родитель выключен (`isActive = false`) и отдельно — в архиве (`isDeleted = true`): дети по-прежнему отсутствуют во всех списках, поиске и sitemap.
  - CMS-override родителя с другим `technicalSpecs` не меняет набор детей в сводке.
- [ ] **Step 2:** `npx vitest run --config vitest.integration.config.ts tests/integration/variant-storefront.integration.test.ts tests/integration/guest-price-leak.integration.test.ts` → FAIL.
- [ ] **Step 3:** Реализация; `attachVariantSummary` вызывается из `normalizeStorefrontRows` с `withOffers: false` и из `getMergedProductById` с `withOffers: true`; запросы к детям выполняются только если на странице есть родители.
- [ ] **Step 4:** те же тесты → PASS; `npm run test:unit` → PASS.
- [ ] **Step 5:** Commit `feat(storefront): hide variant children and summarize parent offers`.

### Task 5: Страница товара — выбор оттенка, корзина, редирект ребёнка

**Files:**
- Modify: `app/[lang]/product/[id]/page.tsx` (редирект и метаданные), `components/ProductInfo.tsx`, `components/ProductVariantSelector.tsx`, `components/AddToCartButton.tsx` (только если нужно передать пустой выбор)
- Test: `e2e/variant-linked-product.spec.ts` (создать, синтетические фикстуры), `e2e/guest-price-leak.spec.ts` (дополнить)

**Interfaces:**
- Consumes: Task 1 (`pickVariantOffer`, `getVariantParentId`), Task 4 (`variantOffers`, сводка).
- Produces: на странице родителя выбранный оттенок становится «эффективным товаром»: `{ ...offer, title: offer.title, images: offer.images?.length ? offer.images : parent.images, description: parent.description }`; его получают `ProductCodes`, `ProductPrices`, `ProductActions` (цена — `getDisplayPrice(offer.price)` из `lib/customer-segmentation`).

- [ ] **Step 1: Failing e2e:**
  - гость на родителе: опции видны, цен нет нигде (включая JSON-LD и RSC-payload), кнопка ведёт ко входу, как у обычного товара.
  - B2B-пользователь: без выбора кнопка «В корзину» неактивна; после выбора показаны SKU/EAN/остаток/цена ребёнка; в корзине строка с id ребёнка и названием «<родитель> — <оттенок>».
  - оттенок с `stock = 0` или без продаваемого ребёнка отображается недоступным и не выбирается.
  - `/product/<childId>` → `/product/<parentId>?shade=<childId>` с предвыбором; ребёнок без действительной связи → 404.
  - товар со старыми вариантами: выбор и надбавка работают как раньше.
- [ ] **Step 2:** `npx playwright test e2e/variant-linked-product.spec.ts e2e/guest-price-leak.spec.ts --project=chromium` → FAIL.
- [ ] **Step 3:** Реализация: в `ProductInfo` при привязанной группе — эффективный товар из `pickVariantOffer`, без `selectedVariants` в корзину; без выбора — родитель с пустым выбором (кнопка неактивна через `getMissingRequiredGroups`). Предвыбор из `searchParams.shade`. `ProductVariantSelector` показывает недоступность по `variantOffers`, не показывает надбавки для привязанной группы. В `page.tsx` и `generateMetadata`: если `getVariantParentId(product)` есть — `redirect` на родителя при действительной связи, иначе `notFound()`.
- [ ] **Step 4:** те же e2e → PASS; `npx tsc --noEmit`; eslint изменённых файлов.
- [ ] **Step 5:** Commit `feat(product): shade selector backed by stock products`.

### Task 6: Сквозная проверка (critical change)

- [ ] `npm run typecheck`, `npm run lint`, `npm test` → PASS.
- [ ] Локальная production-сборка `npm run build` на локальном Docker Postgres (не Neon) + `npm run test:e2e:smoke:critical` → PASS.
- [ ] Ручной деплой Vercel-превью на staging-ветку Neon: синтетический родитель + 3 ребёнка; заказ «по счёту» на ребёнка → резерв у ребёнка, у родителя нет; попытка заказать родителя → отказ.
- [ ] Независимое ревью (`targeted-review`) диффа: checkout, цены, скрытие, доступ гостя.
- [ ] Release handoff: NPM Install — нет; env — нет; миграции — нет.

---

## Часть B. Перенос J.MAKI Professional Hair Color 60ml (после деплоя кода)

Операция с production-БД. Выполняется только после отдельного разрешения владельца, через `db-safe-change`: dry-run → бэкап (JSON «до» + временная Neon-ветка со сроком 7 дней) → одна транзакция на шаг → проверка. Скрипты переноса — вне репозитория (рабочая папка), по образцу переноса 2026-12-01 с `rollback`.

### B0. Решения администратора (до любого шага)

| Оттенок на hairshop.lv | Предлагаемая позиция GrinS | Вопрос |
|---|---|---|
| 8S VERY LIGHT YYTERI SAND BLONDE (значение 3655) | 8026 «Hair Color 9S» | Это 9S? Какое название оттенка показывать? |
| TONERS 5 MIN NO YELLOW | 8044 «Hair Toner No Yellow 10.7» | Подтвердить соответствие и название |
| TONERS 5 MIN SCANDINAVIAN SHINE BLONDE | 8057 «Hair Toner Shine Neutral» | Подтвердить соответствие и название |

Без подтверждения эти три опции не добавляются (родитель стартует с 58). 8 микстонов «0.x» не привязываются и остаются выключенными без изменений.

### B1. Актуальность цен и остатков (read-only, в день переноса)

- Свежая выгрузка GrinS (владелец скачивает на Plesk штатным `verify:ftps` с сохранением, файл передаётся вне репозитория). Для 61 SKU: `price2 > 0` и `Product.price` = `price2`. Расхождение → стоп; владелец запускает штатный prices-only импорт; цены вручную не правятся.
- Остатки: последний `SyncRun` stock-sync `completed` не старше 2 ч (окно 06:20–20:20 UTC); у 61 карточки `stock = grinsStock`, `externalId` = SKU, `isDeleted = false`, `erpPriceMissing = false`.
- Идентичность: у 61 карточки нет `__variantParentId`; `nop390-22555` в Pro не существует; EAN и SKU уникальны.

### B2. Контент детей (скрипт, `isActive` не меняется — остаются выключенными)

Для каждой из 61 (или 58) карточки: `title`/`titleLv`/`titleEn` = «<название родителя на языке> — <название оттенка>», `brand`/`manufacturerName` = J.MAKI, `category` = `hair`, `image`/`images` = фото родителя. Поля цены и остатка не входят в запрос.

### B3. Родитель (админка)

Создать `nop390-22555` (тот же id, что дал бы штатный синк новых товаров hairshop.lv — дубль не появится): RU/LV/EN название и описание с hairshop.lv, бренд J.MAKI, категория `hair`, фото (оригиналы `content/images`), без SKU/EAN/externalId, `isActive = false`. Группа «Krāsu numurs» через «Добавить по SKU» (строки `SKU;оттенок` из таблицы соответствий). Сохранение ставит метки детям.

### B4. Включение детей (скрипт) и проверка скрытия

`isActive = true` для привязанных детей → сброс кэша витрины (`POST /api/admin/storefront-cache/revalidate`) → проверить: дети не видны в каталоге, поиске, sitemap; родитель ещё выключен, значит дети не продаются.

### B5. Включение родителя (админка) и приёмка

Включить родителя → сброс кэша. Проверить гостем (нет цен), B2B-аккаунтом (цены, SKU/EAN/остаток оттенка, корзина с id ребёнка) без оформления заказа; `/product/<childId>` → редирект. Через час — штатный прогон stock-sync без warnings, сводный остаток родителя меняется вместе с детьми.

### Откат

- Родитель: выключить (дети сразу непродаваемы и скрыты).
- Полный: удалить группу у родителя (метки снимаются сервером) → скрипт отката восстанавливает контент и `isActive = false` детей из JSON «до» → родителя архивировать.

### Совместимость с будущей платформой B2B/B2C

- Все коммерческие поля (цена, будущая розничная цена, видимость по каналу, остаток) остаются на дочерней `Product`; у варианта нет собственной логики цен, поэтому канальные правила применятся к оттенкам автоматически, если они реализованы в общей нормализации витрины.
- Сводка родителя считается из нормализованных детей, а не из колонок напрямую — канальная цена попадёт в сводку без доработки.
- Двусторонние ключи (`productId` ↔ `__variantParentId`) детерминированно переносятся в будущую таблицу вариантов или колонку `parentId`, если её введут.
- hairshop-unified не правится; код уходит туда штатными слияниями владельца.
