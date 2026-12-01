---
name: catalog-maintenance
description: Reconcile Hairshop Pro catalog identities and content with hairshop.lv and GrinS, and prepare evidence-backed correction lists without changing ERP data or deleting products.
---

# Catalog maintenance

Invocation authorizes investigation and list preparation only. It does not authorize production writes, ERP changes, archival, deletion, or synchronization.

## Reconcile the catalog

1. Define the exact item set and the decision the result must support. Start with existing admin product search and product views; use [`verify`](../verify/SKILL.md) read-only when an identifier is not exposed there.
2. Resolve `Product.id`, SKU, EAN/barcode, and GrinS `externalId` as distinct identifiers. Preserve formatting and leading zeros, require exact evidence for a binding, and never link products by name or photo alone. Current identity behavior lives in [`schema.prisma`](../../../prisma/schema.prisma), [`products/search`](../../../app/api/admin/products/search/route.ts), and [`sync-runner.ts`](../../../lib/sync/sync-runner.ts).
3. Build one evidence row per candidate: Hairshop Pro identifiers, title/volume, brand, photos, price, stock, and link state; matching hairshop.lv values; matching GrinS code, price tiers, and warehouse evidence. Record source timestamp or file hash and every ambiguity.
4. Determine field ownership from [`hairshop-new-product-sync.md`](../../../docs/hairshop-new-product-sync.md), [`hairshop-catalog-exporter-runbook.md`](../../../docs/hairshop-catalog-exporter-runbook.md), [`upsert-products.ts`](../../../lib/sync/upsert-products.ts), and [`sync-rules.ts`](../../../lib/sync/sync-rules.ts). Do not treat legacy hairshop.lv price or stock as authoritative. Treat quarantine as an evidenced state from the current run/log, not an assumed policy, and keep affected rows out of proposed application until resolved.
5. Review photos, names, volumes, brands, prices, and product bindings separately. Flag duplicate identifiers, conflicting sources, missing evidence, and values that would cross an ownership boundary. One-off audit scripts may be used only after reading and validating their frozen assumptions against the current task.

## Deliverable

Prepare two concise lists when applicable:

- Administrator: Hairshop Pro ID, issue, evidence, owning source, proposed action, and whether a human decision is required.
- GrinS operator: exact GrinS code/SKU, observed value and timestamp, requested check, and supporting file/run reference.

Separate `no change`, `needs decision`, and `approved candidate` rows. Do not edit ERP data or archive/delete products without separate explicit approval. Route any proposed database write through [`db-safe-change`](../db-safe-change/SKILL.md).
