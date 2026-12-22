import { describe, it, expect } from 'vitest'
import { amountInWords, buildInvoiceHtml } from './invoice-template'
import type { Order } from './orders-store'

const order = {
  id: '1001',
  items: [
    {
      id: '12483',
      lineKey: 'k',
      title: 'KALLOS KJMN ARGAN шампунь для окрашенных волос 5000мл',
      brand: 'KALLOS',
      price: 25,
      quantity: 2,
      sku: 'K-1',
    },
  ],
  firstName: 'Jānis',
  lastName: 'Bērziņš',
  email: 'j@b.lv',
  phone: '+371 20000000',
  address: 'Brīvības iela 1',
  city: 'Rīga',
  postalCode: 'LV-1010',
  subtotal: 50,
  discount: 0,
  tax: 8.68,
  delivery: 5,
  total: 55,
  createdAt: '2026-07-18T10:00:00.000Z',
  status: 'processing',
  deliveryMethod: 'courier',
  paymentMethod: 'card',
} as unknown as Order

describe('buildInvoiceHtml', () => {
  it('matches the reference invoice sections and adds the amount in words', () => {
    const html = buildInvoiceHtml(order)
    expect(html).toContain('Pasūtījuma numurs: #1001')
    expect(html).toContain('Pasūtījuma datums: 18.07.2026')
    expect(html).not.toContain('Pasūtījuma datums: 18.07.2026.')
    expect(html).toContain('Preču izsniedzējs')
    expect(html).toContain('Nosaukums')
    expect(html).toContain('Artikuls')
    expect(html).toContain('Maksātājs')
    expect(html).toContain('Saņēmējs')
    expect(html).toContain('Maksāšanas veids: Apmaksa ar karti')
    expect(html).toContain('Preces bez PVN:</td><td>41.32 €')
    expect(html).toContain('class="brand-logo" src="/invoice-logo-2026.png"')
    expect(html).toContain('class="order-number"')
    expect(html).not.toContain('https://hairshop.lv')
    expect(html).toContain('class="seller-name">SIA MIKS PLUS')
    expect(html).toContain('Konts: LV 66 HABA 0551 0366 0410 7<br/>SWIFT: HABALV22')
    expect(html).toContain('class="method-line">Maksāšanas veids: Apmaksa ar karti')
    expect(html).toContain('class="payment-reference"')
    expect(html).toContain('text-align:center;vertical-align:middle')
    expect(html).toContain('Banka: AS Swedbank')
    expect(html).toContain('Maksātājs:</div>')
    expect(html).toContain('Saņēmējs:</div>')
    expect(html).toContain('Adrese: Brīvības iela 1, Rīga, LV-1010')
    expect(html).toContain('Apmaksājot, lūdzu, norādiet rēķina numuru: 1001')
    expect(html).not.toContain('100000001')
    expect(html).not.toContain('Rēķins sagatavots elektroniskā veidā un ir autorizēts')
    expect(html).toContain('Summa vārdiem: Piecdesmit pieci eiro un 00 centi')
    expect(html).toContain('Nodokļu maksātāja kods: LV 40103351370')
    expect(html).toContain('Konts: LV 66 HABA 0551 0366 0410 7')
  })

  describe('the chosen option of a line', () => {
    const withLabels = (...labels: Array<string | undefined>) => ({
      ...order, items: labels.map((variantLabel, index) => ({ ...order.items[0], lineKey: `k${index}`, variantLabel })),
    }) as Order

    it('stands under the title, with the group in the language of the invoice and the value as ordered', () => {
      const lines = withLabels('BASE: BASE XM, Procents: 6%', 'BASE: BASE XT')
      const lv = buildInvoiceHtml(lines)
      expect(lv).toContain('5000мл<br/><small>Bāze: BASE XM, Koncentrācija: 6%</small></td>')
      expect(lv).toContain('<small>Bāze: BASE XT</small>')
      const en = buildInvoiceHtml(lines, undefined, 'en')
      expect(en).toContain('<small>Base: BASE XM, Concentration: 6%</small>')
      expect(en).toContain('<small>Base: BASE XT</small>')
    })

    it('comes from the order even when the title comes from the catalog', () => {
      const html = buildInvoiceHtml(withLabels('Izmērs: M-BLM'), { '12483': 'Jauns nosaukums' })
      expect(html).toContain('<td>Jauns nosaukums<br/><small>Izmērs: M-BLM</small></td>')
    })

    it('is escaped', () => {
      const html = buildInvoiceHtml(withLabels('Izmērs: 5" <b>A&B</b> \'x\''))
      expect(html).not.toContain('<b>A&B')
      expect(html).toContain('&lt;b&gt;A&amp;B&lt;/b&gt;')
    })

    it('leaves a line without options as it was', () => {
      expect(buildInvoiceHtml(withLabels(undefined))).toContain('5000мл</td>')
      expect(buildInvoiceHtml(withLabels(''))).toContain('5000мл</td>')
    })
  })

  it('converts euro totals to Latvian and English words', () => {
    expect(amountInWords(16.14)).toBe('Sešpadsmit eiro un 14 centi')
    expect(amountInWords(1021.05)).toBe('Viens tūkstotis divdesmit viens eiro un 05 centi')
    expect(amountInWords(16.14, 'en')).toBe('Sixteen euros and 14 cents')
  })

  it('renders entirely in Latvian regardless of order snapshot language', () => {
    const html = buildInvoiceHtml(order, {
      '12483': 'KALLOS KJMN ARGAN šampūns krāsotiem matiem 5000ml',
    })
    expect(html).toContain('<html lang="lv">')
    expect(html).toContain('RĒĶINS')
    expect(html).toContain('PVN 21%')
    expect(html).toContain('šampūns krāsotiem matiem')
    expect(html).not.toContain('шампунь')
  })

  it('renders order amounts as real euros, not divided by 100', () => {
    const html = buildInvoiceHtml(order)
    // order.total is already whole-euro decimal (Decimal(12,2) in the DB) — 55, not 5500.
    expect(html).toContain('55.00 €')
    expect(html).toContain('50.00 €')
    expect(html).not.toContain('0.55 €')
  })

  it('includes seller requisites with Latvian address', () => {
    const html = buildInvoiceHtml(order)
    expect(html).toContain('SIA MIKS PLUS')
    expect(html).toContain('Rencēnu iela 10A, Rīga, Latvija, LV-1073')
    expect(html).toContain('LV 40103351370')
  })

  it('falls back to the snapshot title when no Latvian title is known', () => {
    const html = buildInvoiceHtml(order)
    expect(html).toContain('шампунь')
  })

  it('replaces a legacy Russian pickup-store snapshot with the Latvian store address', () => {
    const pickupOrder = {
      ...order,
      deliveryMethod: 'pickup',
      address: 'Рига (Иманта) — Аннинмуйжас булварис 82, Рига, LV-1029, Латвия',
      city: 'Рига',
      postalCode: undefined,
    } as unknown as Order
    const html = buildInvoiceHtml(pickupOrder)
    expect(html).toContain('Rīga (Imanta) — Anniņmuižas bulvāris 82, Rīga, LV-1029, Latvija')
    expect(html).not.toContain('Аннинмуйжас')
    expect(html).not.toContain('>Рига')
  })

  it('resolves the pickup store by pickupStoreId when present', () => {
    const pickupOrder = {
      ...order,
      deliveryMethod: 'pickup',
      pickupStoreId: 'riga-office',
      address: 'что-то устаревшее',
      city: 'Рига',
    } as unknown as Order
    const html = buildInvoiceHtml(pickupOrder)
    expect(html).toContain('Rīgas birojs — Rencēnu iela 10a, Rīga, LV-1073, Latvija')
  })

  it('keeps the customer-entered address for courier orders', () => {
    const html = buildInvoiceHtml(order)
    expect(html).toContain('Brīvības iela 1')
    expect(html).toContain('LV-1010')
  })

  it('renders English labels and titles when lang=en', () => {
    const html = buildInvoiceHtml(
      order,
      { '12483': 'KALLOS KJMN ARGAN shampoo for coloured hair 5000ml' },
      'en'
    )
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('INVOICE')
    expect(html).toContain('Goods supplier:</div>')
    expect(html).toContain('Incl. VAT 21% on goods')
    expect(html).toContain('shampoo for coloured hair')
    expect(html).not.toContain('шампунь')
    expect(html).not.toContain('RĒĶINS')
  })

  it('keeps seller and pickup addresses Latvian in the English invoice', () => {
    const pickupOrder = {
      ...order,
      deliveryMethod: 'pickup',
      pickupStoreId: 'riga-office',
      address: 'что-то устаревшее',
      city: 'Рига',
    } as unknown as Order
    const html = buildInvoiceHtml(pickupOrder, undefined, 'en')
    expect(html).toContain('Rencēnu iela 10A, Rīga, Latvija, LV-1073')
    expect(html).toContain('Rīgas birojs — Rencēnu iela 10a, Rīga, LV-1073, Latvija')
  })
})

describe('buildInvoiceHtml payer block', () => {
  it('shows the customer number only in the payer block', () => {
    const html = buildInvoiceHtml({ ...order, customerCardNumber: 'HS-12345' } as Order)

    expect(html).toContain('Klienta numurs: HS-12345')
    expect(html.match(/Klienta numurs:/g)).toHaveLength(1)
    expect(html.indexOf('Klienta numurs: HS-12345')).toBeLessThan(html.indexOf('Saņēmējs:</div>'))
  })

  it('omits the customer number line when the payer has no card number', () => {
    expect(buildInvoiceHtml(order)).not.toContain('Klienta numurs:')
    expect(buildInvoiceHtml({ ...order, customerCardNumber: '   ' } as Order)).not.toContain('Klienta numurs:')
  })

  it('escapes the customer number', () => {
    const html = buildInvoiceHtml({ ...order, customerCardNumber: '<script>alert(1)</script>' } as Order)

    expect(html).toContain('Klienta numurs: &lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>alert(1)</script>')
  })

  it('automatically uses the code supplied at checkout in both invoice languages', () => {
    const invoiceOrder = { ...order, legalDetails: { customerType: 'individual', invoicePersonalCode: '010101-12345' } } as Order
    for (const lang of ['lv', 'en'] as const) {
      expect(buildInvoiceHtml(invoiceOrder, undefined, lang)).toContain('010101-12345')
    }
    expect(buildInvoiceHtml(order)).not.toContain('010101-12345')
  })

  it('escapes the customer-supplied invoice code', () => {
    const html = buildInvoiceHtml({ ...order, legalDetails: { customerType: 'individual', invoicePersonalCode: '<script>alert(1)</script>' } } as Order)
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>alert(1)</script>')
  })

  it('shows the personal code for an individual order when one is entered for this invoice', () => {
    const html = buildInvoiceHtml(
      { ...order, legalDetails: { customerType: 'individual' } } as unknown as Order,
      undefined,
      'lv',
      '',
      '010101-12345'
    )

    expect(html).toContain('Personas kods: 010101-12345')
    expect(html).toContain('Jānis Bērziņš')
    expect(html).not.toContain('Uzņēmums')
  })

  it('omits the personal code line for an individual order when none was entered — no code is requested', () => {
    const html = buildInvoiceHtml({
      ...order,
      legalDetails: { customerType: 'individual' },
    } as unknown as Order)

    expect(html).not.toContain('Personas kods')
    expect(html).toContain('Jānis Bērziņš')
  })

  it('shows company details instead of the personal name for a company order', () => {
    const html = buildInvoiceHtml({
      ...order,
      legalDetails: {
        customerType: 'company',
        companyName: 'SIA Test',
        regNumber: '40001234567',
        vatNumber: 'LV40001234567',
        legalAddress: 'Rencēnu iela 10A, Rīga, LV-1073',
        bankName: 'Swedbank',
        iban: 'LV80BANK0000435195001',
      },
    } as unknown as Order)

    expect(html).toContain('Uzņēmums: <strong>SIA Test</strong>')
    expect(html).toContain('Reģistrācijas numurs: 40001234567')
    expect(html).toContain('PVN numurs: LV40001234567')
    expect(html).toContain('Rencēnu iela 10A, Rīga, LV-1073')
    expect(html).toContain('Swedbank')
    expect(html).toContain('Kontaktpersona: Jānis Bērziņš')
    expect(html).not.toContain('Personas kods')
  })

  it('omits the VAT line for a company order without a VAT number', () => {
    const html = buildInvoiceHtml({
      ...order,
      legalDetails: {
        customerType: 'company',
        companyName: 'SIA Test',
        regNumber: '40001234567',
        legalAddress: 'Rencēnu iela 10A, Rīga, LV-1073',
        bankName: 'Swedbank',
        iban: 'LV80BANK0000435195001',
      },
    } as unknown as Order)

    expect(html).not.toContain('PVN numurs:')
  })

  it('falls back to plain name/address for legacy orders with no legalDetails', () => {
    const html = buildInvoiceHtml(order)

    expect(html).toContain('Jānis Bērziņš')
    expect(html).not.toContain('Personas kods')
    expect(html).not.toContain('Uzņēmums')
  })

  it('escapes company-controlled fields', () => {
    const html = buildInvoiceHtml({
      ...order,
      legalDetails: {
        customerType: 'company',
        companyName: '<img src=x onerror=alert(1)>',
        regNumber: '1',
        legalAddress: 'x',
        bankName: 'x',
        iban: 'x',
      },
    } as unknown as Order)

    expect(html).not.toContain('<img src=x onerror')
    expect(html).toContain('&lt;img src=x onerror')
  })

  it('shows a free unit at its normal price with a 100% discount and leaves the totals alone', () => {
    const rule = { campaignId: 'g', giftMechanic: 'cheapest', buyQuantity: 2, getQuantity: 1, maxApplications: null, minOrderAmount: 0 }
    const item = { ...order.items[0], promotionRules: [rule] }
    const gift = {
      ...order, subtotal: 58, discount: 8, total: 55,
      items: [item, { ...item, id: 'gift', sku: 'G-1', price: 8, quantity: 1, promotionDiscount: 8, promotionDiscountedUnits: 1 }],
    } as unknown as Order
    const lv = buildInvoiceHtml(gift)
    expect(lv.match(/t\. sk\. dāvanā: 1 gab\., atlaide 100%: −8\.00 €/g)).toHaveLength(1)
    expect(lv).toContain('<td>8.00 €</td><td>1</td><td>8.00 €</td>')
    expect(lv).toContain('<tr><td>Atlaide</td><td>−8.00 €</td></tr>')
    expect(buildInvoiceHtml(gift, undefined, 'en')).toContain('incl. gift: 1 pc, 100% discount: −8.00 €')
    expect(buildInvoiceHtml({ ...gift, items: [{ ...item, promotionRules: undefined, promotionDiscount: 4, promotionDiscountedUnits: 1 }] } as unknown as Order)).not.toContain('dāvanā')
  })
})

describe('invoice totals', () => {
  /** Rows of the totals table: label and amount in cents. */
  const rowsOf = (values: Record<string, unknown>, lang: 'lv' | 'en' = 'lv') => {
    const html = buildInvoiceHtml({ ...order, ...values } as unknown as Order, undefined, lang)
    const table = html.slice(html.indexOf('<table class="totals">'), html.indexOf('</table>', html.indexOf('<table class="totals">')))
    return [...table.matchAll(/<tr[^>]*><td>([^<]*?):?<\/td><td>(−?)([\d.]+) €<\/td><\/tr>/g)]
      .map(([, label, minus, amount]) => [label, Math.round(Number(amount) * 100) * (minus ? -1 : 1)] as const)
  }
  /** What stands above the total has to add up to it. */
  const expectSum = (rows: ReturnType<typeof rowsOf>, total: string) => {
    const index = rows.findIndex(([label]) => label === total)
    expect(rows.slice(0, index).reduce((sum, [, cents]) => sum + cents, 0)).toBe(rows[index][1])
  }

  it.each([
    ['discount only', { subtotal: 121, discount: 60.5, delivery: 0, tax: 10.5, total: 60.5 }],
    ['delivery', { subtotal: 121, discount: 0, delivery: 10, tax: 21, total: 131 }],
    ['discount, delivery and points', { subtotal: 121, discount: 60.5, delivery: 10, tax: 10.5, bonusSpent: 500, total: 65.5 }],
    ['staff order without stored VAT', { subtotal: 121, discount: 0, delivery: 0, tax: 0, total: 121 }],
    ['company', { subtotal: 121, discount: 0, delivery: 0, tax: 21, total: 121, legalDetails: { customerType: 'company', companyName: 'SIA Tests', regNumber: '1', vatNumber: 'LV1', legalAddress: 'x', bankName: '', iban: '' } }],
  ])('add up with VAT inside the prices: %s', (_, values) => {
    expectSum(rowsOf(values), 'Pasūtījuma summa')
    expectSum(rowsOf(values, 'en'), 'TOTAL')
  })

  it('name the VAT as a part of the goods, below the total', () => {
    const values = { subtotal: 121, discount: 60.5, delivery: 10, tax: 10.5, bonusSpent: 500, total: 65.5 }
    expect(rowsOf(values)).toEqual([
      ['Preces ar PVN', 12100], ['Atlaide', -6050], ['Piegāde', 1000], ['Izmantotie bonusi', -500], ['Pasūtījuma summa', 6550],
      ['Preces bez PVN', 5000], ['T.sk. PVN 21% par precēm', 1050],
    ])
    expect(rowsOf(values, 'en')).toEqual([
      ['Goods incl. VAT', 12100], ['Discount', -6050], ['Delivery', 1000], ['Bonus points used', -500], ['TOTAL', 6550],
      ['Goods excl. VAT', 5000], ['Incl. VAT 21% on goods', 1050],
    ])
  })

  it('name the VAT of every line of an order placed under the stage 3 rules, below the total', () => {
    // 121.00 goods 21.00, discount line -10.50, delivery 1.74, 5.00 of points -0.87.
    const values = { vatModel: 'lines', items: [{ ...order.items[0], price: 121, quantity: 1 }], subtotal: 121, discount: 60.5, delivery: 10, tax: 11.37, bonusSpent: 500, total: 65.5 }
    const lv = rowsOf(values)
    const en = rowsOf(values, 'en')
    expect(lv).toEqual([
      ['Preces ar PVN', 12100], ['Atlaide (ATL)', -6050], ['Piegāde', 1000], ['Izmantotie bonusi (ATL)', -500], ['Pasūtījuma summa', 6550],
      ['Summa bez PVN', 5413], ['T.sk. PVN 21%', 1137],
    ])
    expect(en).toEqual([
      ['Goods incl. VAT', 12100], ['Discount (ATL)', -6050], ['Delivery', 1000], ['Bonus points used (ATL)', -500], ['TOTAL', 6550],
      ['Total excl. VAT', 5413], ['Incl. VAT 21%', 1137],
    ])
    expectSum(lv, 'Pasūtījuma summa')
  })

  it('shows the discounted gift line and only the remaining discount as ATL', () => {
    const item = { ...order.items[0], price: 9, quantity: 3, promotionId: 'gift', promotionDiscount: 9,
      promotionRules: [{ campaignId: 'gift' }], promotionDiscountedUnits: 1 }
    const values = { ...order, vatModel: 'lines', items: [item], subtotal: 27, discount: 10, delivery: 0, tax: 2.95, total: 17 }
    const html = buildInvoiceHtml(values as unknown as Order, undefined, 'en')
    expect(html).toContain('100% discount: −9.00 €')
    expect(html).toContain('<td>9.00 €</td><td>3</td><td>18.00 €</td>')
    expect(rowsOf(values, 'en')).toEqual([
      ['Goods incl. VAT', 1800], ['Discount (ATL)', -100], ['Delivery', 0], ['TOTAL', 1700],
      ['Total excl. VAT', 1405], ['Incl. VAT 21%', 295],
    ])
    expect(html).toContain('VAT breakdown')
  })

  it('keeps the historical zero VAT and cent-exact total after a provider change', () => {
    const values = { paymentMethod: 'Payments.CheckMoneyOrder', paymentProvider: 'manual',
      subtotal: 100.03, discount: 0.02, delivery: 5.07, tax: 0, total: 105.08 }
    const lv = rowsOf(values)
    const en = rowsOf(values, 'en')
    expect(lv).toEqual([
      ['Preces bez PVN', 10003], ['Atlaide', -2], ['Piegāde', 507], ['PVN 21%', 0], ['Pasūtījuma summa', 10508],
    ])
    expect(en).toEqual([
      ['Goods excl. VAT', 10003], ['Discount', -2], ['Delivery', 507], ['VAT (21%)', 0], ['TOTAL', 10508],
    ])
    expectSum(lv, 'Pasūtījuma summa')
    expectSum(en, 'TOTAL')
  })

  it('keep VAT on top for an order imported from the old shop', () => {
    const rows = rowsOf({ paymentMethod: 'Payments.CheckMoneyOrder', subtotal: 110, discount: 10, delivery: 10, tax: 23.1, total: 133.1 })
    expect(rows).toEqual([
      ['Preces bez PVN', 11000], ['Atlaide', -1000], ['Piegāde', 1000], ['PVN 21%', 2310], ['Pasūtījuma summa', 13310],
    ])
  })
})
