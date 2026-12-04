import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The legacy nopCommerce variant backfills must never overwrite a parent whose variant
// group an administrator has already linked to stock products.
const SKIP_LINKED = `AND COALESCE("technicalSpecs"->>'__variantGroupsJson', '') NOT LIKE '%"productId"%'`

describe.each(['migrate-product-variants.ts', 'restore-variant-groups.ts'])('scripts/%s', (file) => {
  it('skips products whose current variant groups are linked to stock products', () => {
    const source = readFileSync(path.join(__dirname, file), 'utf8')
    const updates = source.match(/UPDATE "Product"[\s\S]*?`/g) ?? []
    expect(updates.length).toBeGreaterThan(0)
    for (const sql of updates) expect(sql).toContain(SKIP_LINKED)
  })
})
