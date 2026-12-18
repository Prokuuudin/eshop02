import { describe, expect, it } from 'vitest'
import { getVariantGroups, getMissingRequiredGroups, getPreselectedVariants, isSelectedVariantsInput, resolveSelectedVariants, sumPriceAdjustment, VARIANT_PARENT_KEY, getLinkedVariantGroup, isVariantParent, getVariantParentId, getLinkedChildIds, validateLinkedVariantGroups, isValidVariantLink, pickVariantOffer, isVariantOptionAvailable, getInitialVariantSelection } from './product-variants'
import type { VariantGroup, SelectedVariant, Product } from '@/data/products'

describe('getVariantGroups', () => {
  it('returns undefined when technicalSpecs is missing', () => {
    expect(getVariantGroups({})).toBeUndefined()
    expect(getVariantGroups({ technicalSpecs: undefined })).toBeUndefined()
    expect(getVariantGroups({ technicalSpecs: null })).toBeUndefined()
  })

  it('returns undefined when the reserved key is absent', () => {
    expect(getVariantGroups({ technicalSpecs: { 'Объём': '50 мл' } })).toBeUndefined()
  })

  it('parses valid JSON under the reserved key', () => {
    const groups: VariantGroup[] = [
      { name: 'Krāsu numurs', required: true, options: [{ value: 'A-11' }, { value: 'A-12', priceAdjustment: 1.5 }] },
    ]
    const result = getVariantGroups({ technicalSpecs: { __variantGroupsJson: JSON.stringify(groups) } })
    expect(result).toEqual(groups)
  })

  it('returns undefined on malformed JSON instead of throwing', () => {
    expect(getVariantGroups({ technicalSpecs: { __variantGroupsJson: '{not json' } })).toBeUndefined()
  })

  it('returns undefined when the parsed value is not an array', () => {
    expect(getVariantGroups({ technicalSpecs: { __variantGroupsJson: '{"a":1}' } })).toBeUndefined()
  })
})

describe('getMissingRequiredGroups', () => {
  const groups: VariantGroup[] = [
    { name: 'Krāsu numurs', required: true, options: [{ value: 'A-11' }] },
    { name: 'Izmērs', required: false, options: [{ value: 'M' }] },
  ]

  it('returns required groups with no matching selection', () => {
    const missing = getMissingRequiredGroups(groups, [])
    expect(missing).toEqual([groups[0]])
  })

  it('returns empty array when all required groups are selected', () => {
    const selected: SelectedVariant[] = [{ groupName: 'Krāsu numurs', value: 'A-11' }]
    expect(getMissingRequiredGroups(groups, selected)).toEqual([])
  })

  it('ignores optional groups entirely', () => {
    expect(getMissingRequiredGroups(groups, [{ groupName: 'Krāsu numurs', value: 'A-11' }])).toEqual([])
  })

  it('treats undefined groups as no groups', () => {
    expect(getMissingRequiredGroups(undefined, [])).toEqual([])
  })
})

describe('getPreselectedVariants', () => {
  it('returns preselected option per group with its priceAdjustment', () => {
    const groups: VariantGroup[] = [
      {
        name: 'COLOR BASIC',
        required: true,
        displayType: 'imageSquares',
        options: [{ value: '111', preselected: true, image: 'https://x/1.jpeg' }, { value: '113' }],
      },
      {
        name: 'BASE',
        required: true,
        options: [
          { value: 'BASE XT/', priceAdjustment: -42.5 },
          { value: 'BASE XC', preselected: true },
        ],
      },
    ]
    expect(getPreselectedVariants(groups)).toEqual([
      { groupName: 'COLOR BASIC', value: '111', priceAdjustment: undefined },
      { groupName: 'BASE', value: 'BASE XC', priceAdjustment: undefined },
    ])
  })

  it('skips groups without a preselected option', () => {
    const groups: VariantGroup[] = [
      { name: 'Izmērs', required: false, options: [{ value: 'M' }, { value: 'L' }] },
    ]
    expect(getPreselectedVariants(groups)).toEqual([])
  })

  it('returns empty array for undefined groups', () => {
    expect(getPreselectedVariants(undefined)).toEqual([])
  })

  it('carries priceAdjustment of the preselected option', () => {
    const groups: VariantGroup[] = [
      { name: 'BASE', required: true, options: [{ value: 'BASE XM', priceAdjustment: 46.04, preselected: true }] },
    ]
    expect(getPreselectedVariants(groups)).toEqual([
      { groupName: 'BASE', value: 'BASE XM', priceAdjustment: 46.04 },
    ])
  })
})

describe('sumPriceAdjustment', () => {
  it('sums priceAdjustment across selected variants', () => {
    const selected: SelectedVariant[] = [
      { groupName: 'a', value: '1', priceAdjustment: 1.5 },
      { groupName: 'b', value: '2', priceAdjustment: 2.5 },
    ]
    expect(sumPriceAdjustment(selected)).toBe(4)
  })

  it('treats missing priceAdjustment as 0', () => {
    expect(sumPriceAdjustment([{ groupName: 'a', value: '1' }])).toBe(0)
  })

  it('returns 0 for an empty array', () => {
    expect(sumPriceAdjustment([])).toBe(0)
  })
})

describe('resolveSelectedVariants — checkout re-derives the choice from DB variant groups', () => {
  const specs = {
    __variantGroupsJson: JSON.stringify([
      { name: 'BASE', required: true, options: [{ value: 'XT', priceAdjustment: -42.5 }, { value: 'XM', priceAdjustment: 46.04 }] },
      { name: 'COLOR', required: false, options: [{ value: '111' }] },
    ]),
  }

  it('treats a missing selection as no variants', () => {
    expect(resolveSelectedVariants(specs, undefined)).toEqual([])
    expect(resolveSelectedVariants(null, null)).toEqual([])
  })

  it('keeps an existing option and takes priceAdjustment from the product, not the request', () => {
    expect(resolveSelectedVariants(specs, [
      { groupName: 'BASE', value: 'XM', priceAdjustment: -999 },
      { groupName: 'COLOR', value: '111', priceAdjustment: 5 },
    ])).toEqual([
      { groupName: 'BASE', value: 'XM', priceAdjustment: 46.04 },
      { groupName: 'COLOR', value: '111' },
    ])
  })

  it.each([
    [[{ groupName: 'BASE', value: 'FORGED' }]],
    [[{ groupName: 'NOPE', value: 'XT' }]],
    [[{ groupName: 'BASE', value: 'XT' }, { groupName: 'BASE', value: 'XM' }]],
    ['BASE=XT'],
    [[{ groupName: 'BASE' }]],
  ])('rejects a selection the product does not offer: %j', (requested) => {
    expect(resolveSelectedVariants(specs, requested)).toBeNull()
  })

  it('rejects any selection for a product without variant groups', () => {
    expect(resolveSelectedVariants({}, [{ groupName: 'BASE', value: 'XT' }])).toBeNull()
  })

  it('shape-checks untrusted input without a DB lookup', () => {
    expect(isSelectedVariantsInput(undefined)).toBe(true)
    expect(isSelectedVariantsInput([{ groupName: 'a', value: 'b' }])).toBe(true)
    expect(isSelectedVariantsInput([{ groupName: 'a', value: 1 }])).toBe(false)
    expect(isSelectedVariantsInput([{ groupName: 'a'.repeat(201), value: 'b' }])).toBe(false)
    expect(isSelectedVariantsInput(Array.from({ length: 21 }, () => ({ groupName: 'a', value: 'b' })))).toBe(false)
  })
})

const linkedGroup = (overrides: Partial<VariantGroup> = {}): VariantGroup => ({
  name: 'Shade',
  required: true,
  options: [{ value: 'S1', productId: 'child-1' }, { value: 'S2', productId: 'child-2' }],
  ...overrides,
})
const specsOf = (groups: VariantGroup[]) => ({ __variantGroupsJson: JSON.stringify(groups) })

describe('linked variant helpers', () => {
  it('exposes the reserved parent key', () => {
    expect(VARIANT_PARENT_KEY).toBe('__variantParentId')
  })

  it('getLinkedVariantGroup returns the group with productId options only', () => {
    const plain: VariantGroup = { name: 'Size', required: false, options: [{ value: 'L' }] }
    expect(getLinkedVariantGroup(undefined)).toBeUndefined()
    expect(getLinkedVariantGroup([plain])).toBeUndefined()
    expect(getLinkedVariantGroup([plain, linkedGroup()])?.name).toBe('Shade')
  })

  it('isVariantParent / getLinkedChildIds / getVariantParentId', () => {
    expect(isVariantParent({ technicalSpecs: specsOf([linkedGroup()]) })).toBe(true)
    expect(isVariantParent({ technicalSpecs: specsOf([{ name: 'a', required: false, options: [{ value: 'x' }] }]) })).toBe(false)
    expect(isVariantParent({ technicalSpecs: { __variantGroupsJson: '{bad' } })).toBe(false)
    expect(isVariantParent({})).toBe(false)
    expect(getLinkedChildIds([linkedGroup()])).toEqual(['child-1', 'child-2'])
    expect(getLinkedChildIds(undefined)).toEqual([])
    expect(getVariantParentId({ technicalSpecs: { [VARIANT_PARENT_KEY]: 'p1' } })).toBe('p1')
    expect(getVariantParentId({ technicalSpecs: { [VARIANT_PARENT_KEY]: '' } })).toBeUndefined()
    expect(getVariantParentId({ technicalSpecs: null })).toBeUndefined()
  })
})

describe('validateLinkedVariantGroups', () => {
  it('accepts a valid linked group', () => {
    expect(validateLinkedVariantGroups([linkedGroup()], 'parent')).toEqual([])
  })
  it('accepts legacy groups without productId', () => {
    const legacy: VariantGroup = { name: 'Size', required: false, options: [{ value: 'L', priceAdjustment: 2 }] }
    expect(validateLinkedVariantGroups([legacy, { ...legacy, name: 'Other' }], 'parent')).toEqual([])
  })
  it('flags partial links', () => {
    expect(validateLinkedVariantGroups([linkedGroup({ options: [{ value: 'S1', productId: 'child-1' }, { value: 'S2' }] })], 'parent')).toEqual(['partial_links'])
  })
  it('flags mixed groups', () => {
    const other: VariantGroup = { name: 'Size', required: true, options: [{ value: 'L' }] }
    expect(validateLinkedVariantGroups([linkedGroup(), other], 'parent')).toEqual(['mixed_groups'])
  })
  it('flags not required', () => {
    expect(validateLinkedVariantGroups([linkedGroup({ required: false })], 'parent')).toEqual(['not_required'])
  })
  it('flags price adjustment', () => {
    expect(validateLinkedVariantGroups([linkedGroup({ options: [{ value: 'S1', productId: 'child-1', priceAdjustment: 1 }, { value: 'S2', productId: 'child-2' }] })], 'parent')).toEqual(['price_adjustment'])
  })
  it('flags duplicate child', () => {
    expect(validateLinkedVariantGroups([linkedGroup({ options: [{ value: 'S1', productId: 'child-1' }, { value: 'S2', productId: 'child-1' }] })], 'parent')).toEqual(['duplicate_child'])
  })
  it('flags self link', () => {
    expect(validateLinkedVariantGroups([linkedGroup()], 'child-1')).toEqual(['self_link'])
  })
})

describe('isValidVariantLink', () => {
  const parent = { id: 'parent', isActive: true, isDeleted: false, technicalSpecs: specsOf([linkedGroup()]) }
  const child = { id: 'child-1', technicalSpecs: { [VARIANT_PARENT_KEY]: 'parent' } }

  it('is true only when all four conditions hold', () => {
    expect(isValidVariantLink(parent, child)).toBe(true)
  })
  it('is false for inactive or deleted parent', () => {
    expect(isValidVariantLink({ ...parent, isActive: false }, child)).toBe(false)
    expect(isValidVariantLink({ ...parent, isDeleted: true }, child)).toBe(false)
  })
  it('is false when the parent has no option for the child', () => {
    expect(isValidVariantLink(parent, { ...child, id: 'child-9' })).toBe(false)
  })
  it('is false when the child points to another parent or none', () => {
    expect(isValidVariantLink(parent, { id: 'child-1', technicalSpecs: { [VARIANT_PARENT_KEY]: 'other' } })).toBe(false)
    expect(isValidVariantLink(parent, { id: 'child-1', technicalSpecs: {} })).toBe(false)
    expect(isValidVariantLink(parent, { id: 'child-1', technicalSpecs: null })).toBe(false)
  })
  it('is false for malformed groups JSON or non-object specs', () => {
    expect(isValidVariantLink({ ...parent, technicalSpecs: { __variantGroupsJson: '{bad' } }, child)).toBe(false)
    expect(isValidVariantLink({ ...parent, technicalSpecs: 'x' }, child)).toBe(false)
  })
})

describe('pickVariantOffer', () => {
  const offers = [{ id: 'child-1' }, { id: 'child-2' }] as Product[]
  it('returns the offer of the selected option', () => {
    expect(pickVariantOffer(offers, [linkedGroup()], [{ groupName: 'Shade', value: 'S2' }])?.id).toBe('child-2')
  })
  it('returns undefined without selection, offers, or for legacy groups', () => {
    expect(pickVariantOffer(offers, [linkedGroup()], [])).toBeUndefined()
    expect(pickVariantOffer(undefined, [linkedGroup()], [{ groupName: 'Shade', value: 'S1' }])).toBeUndefined()
    const legacy: VariantGroup = { name: 'Size', required: false, options: [{ value: 'L' }] }
    expect(pickVariantOffer(offers, [legacy], [{ groupName: 'Size', value: 'L' }])).toBeUndefined()
  })
})

describe('malformed stored options', () => {
  const malformed = [{ name: 'Shade', required: true, options: [null, 'x', { value: 'S1', productId: 'child-1' }] }] as unknown as VariantGroup[]
  const specs = { __variantGroupsJson: JSON.stringify(malformed) }
  it('never throws on null or non-object options', () => {
    expect(isVariantParent({ technicalSpecs: specs })).toBe(true)
    expect(getLinkedChildIds(malformed)).toEqual(['child-1'])
    expect(() => validateLinkedVariantGroups(malformed, 'parent')).not.toThrow()
    expect(pickVariantOffer([{ id: 'child-1' }] as Product[], malformed, [{ groupName: 'Shade', value: 'S1' }])?.id).toBe('child-1')
    const parent = { id: 'parent', isActive: true, isDeleted: false, technicalSpecs: specs }
    expect(isValidVariantLink(parent, { id: 'child-9', technicalSpecs: { [VARIANT_PARENT_KEY]: 'parent' } })).toBe(false)
    expect(isValidVariantLink(parent, { id: 'child-1', technicalSpecs: { [VARIANT_PARENT_KEY]: 'parent' } })).toBe(true)
  })
  it('only-null options are not a linked group', () => {
    const nulls = [{ name: 'Shade', required: true, options: [null] }] as unknown as VariantGroup[]
    expect(isVariantParent({ technicalSpecs: { __variantGroupsJson: JSON.stringify(nulls) } })).toBe(false)
    expect(validateLinkedVariantGroups(nulls, 'parent')).toEqual([])
  })
  it('priceAdjustment 0 on a linked option is rejected', () => {
    expect(validateLinkedVariantGroups([linkedGroup({ options: [{ value: 'S1', productId: 'child-1', priceAdjustment: 0 }, { value: 'S2', productId: 'child-2' }] })], 'parent')).toEqual(['price_adjustment'])
  })
  it('empty productId counts as unlinked', () => {
    expect(getLinkedVariantGroup([{ name: 'a', required: true, options: [{ value: 'x', productId: '' }] }])).toBeUndefined()
    expect(validateLinkedVariantGroups([linkedGroup({ options: [{ value: 'S1', productId: 'child-1' }, { value: 'S2', productId: '' }] })], 'parent')).toEqual(['partial_links'])
  })
})

describe('shade availability and initial selection', () => {
  const offers = [
    { id: 'child-1', stock: 4 },
    { id: 'child-2', stock: 0 },
    { id: 'child-3', stock: 9, priceUnavailable: true },
  ] as Product[]
  const group = linkedGroup({ options: [
    { value: 'S1', productId: 'child-1' }, { value: 'S2', productId: 'child-2' },
    { value: 'S3', productId: 'child-3' }, { value: 'S4', productId: 'child-4' },
  ] })

  it('a shade is available only with an offered, purchasable child in stock', () => {
    expect(group.options.map((option) => isVariantOptionAvailable(option, offers))).toEqual([true, false, false, false])
    expect(isVariantOptionAvailable({ value: 'S1', productId: 'child-1' }, undefined)).toBe(false)
    expect(isVariantOptionAvailable({ value: 'legacy' }, offers)).toBe(false)
  })

  it('preselects the requested shade only when it is available', () => {
    expect(getInitialVariantSelection([group], offers, 'child-1')).toEqual([{ groupName: 'Shade', value: 'S1' }])
    expect(getInitialVariantSelection([group], offers, 'child-2')).toEqual([])
    expect(getInitialVariantSelection([group], offers, 'child-4')).toEqual([])
    expect(getInitialVariantSelection([group], offers, 'unknown')).toEqual([])
    expect(getInitialVariantSelection([group], offers)).toEqual([])
  })

  it('a preselected linked option counts only when available; an available shade wins over it', () => {
    const preselected = linkedGroup({ options: [{ value: 'S1', productId: 'child-1' }, { value: 'S2', productId: 'child-2', preselected: true }] })
    expect(getInitialVariantSelection([preselected], offers)).toEqual([])
    const inStock = [...offers, { id: 'child-5', stock: 1 }] as Product[]
    const available = linkedGroup({ options: [
      { value: 'S1', productId: 'child-1', preselected: true }, { value: 'S2', productId: 'child-2' }, { value: 'S5', productId: 'child-5' },
    ] })
    expect(getInitialVariantSelection([available], inStock)).toEqual([{ groupName: 'Shade', value: 'S1' }])
    expect(getInitialVariantSelection([available], inStock, 'child-5')).toEqual([{ groupName: 'Shade', value: 'S5' }])
    expect(getInitialVariantSelection([available], inStock, 'child-2')).toEqual([{ groupName: 'Shade', value: 'S1' }])
  })

  it('legacy groups keep their preselection exactly as before', () => {
    const legacy: VariantGroup[] = [{ name: 'Size', required: true, options: [{ value: 'M' }, { value: 'L', priceAdjustment: 2.5, preselected: true }] }]
    expect(getInitialVariantSelection(legacy, undefined, 'child-1')).toEqual(getPreselectedVariants(legacy))
    expect(getInitialVariantSelection(undefined, offers, 'child-1')).toEqual([])
  })
})

describe('buildVariantKey', () => {
  it('does not depend on the order in which the options were chosen', async () => {
    const { buildVariantKey } = await import('./product-variants')
    const colour = { groupName: 'Colour', value: 'Red' }
    const size = { groupName: 'Size', value: 'L' }
    expect(buildVariantKey([colour, size])).toBe(buildVariantKey([size, colour]))
    expect(buildVariantKey([colour, size])).not.toBe(buildVariantKey([{ ...colour, value: 'Blue' }, size]))
    expect(buildVariantKey([{ groupName: 'a=1,b', value: '2' }])).not.toBe(buildVariantKey([{ groupName: 'a', value: '1' }, { groupName: 'b', value: '2' }]))
  })

  it('ignores the price adjustment and has no key without options', async () => {
    const { buildVariantKey } = await import('./product-variants')
    expect(buildVariantKey([{ groupName: 'Size', value: 'L', priceAdjustment: 3 } as { groupName: string; value: string }])).toBe(buildVariantKey([{ groupName: 'Size', value: 'L' }]))
    expect(buildVariantKey([])).toBeUndefined()
    expect(buildVariantKey(undefined)).toBeUndefined()
  })
})
