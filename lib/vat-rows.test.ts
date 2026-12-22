import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { translations } from '@/data/translations'
import { formatEuro } from '@/lib/utils'
import type { Invoice } from '@/lib/invoices-store'
import { storedVatBreakdown } from './tax'

/** VAT inside the prices is never an addend of the total on a screen: it stands below it. */

const { page } = vi.hoisted(() => ({ page: { current: {} as Record<string, unknown> } }))
vi.mock('@/app/[lang]/order/[id]/useOrderPage', () => ({ useOrderPage: () => page.current }))
vi.mock('@/lib/use-translation', () => ({ useTranslation: () => ({ language: 'en', t }) }))
vi.mock('@/lib/toast-context', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/components/LocalizedLink', () => ({ default: () => null }))
vi.mock('@/components/ReturnRequestDialog', () => ({ default: () => null }))
vi.mock('@/app/[lang]/admin/orders/OrderEditForm', () => ({ OrderEditForm: () => null }))
vi.mock('@/app/[lang]/admin/orders/OrderQuickActions', () => ({ OrderQuickActions: () => null }))
vi.mock('@/app/[lang]/admin/orders/StockAcknowledgment', () => ({ StockAcknowledgment: () => null }))

import OrderPage from '@/app/[lang]/order/[id]/page'
import { OrderListItem } from '@/app/[lang]/admin/orders/OrderListItem'
import InvoiceViewer from '@/components/InvoiceViewer'

function t(key: string, fallback?: string, params: Record<string, string | number> = {}): string {
  return (translations.en[key] ?? fallback ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]))
}
const euro = (value: number) => formatEuro(value, 'en-US')
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')

const goods = { id: 'o1', createdAt: '2026-12-01T10:00:00Z', items: [], firstName: 'Test', lastName: 'Buyer', email: 'a@example.test', phone: '1', address: 'x', city: 'Riga', country: 'LV', deliveryMethod: 'post', paymentStatus: 'unpaid' }
const order = { ...goods, paymentProvider: 'manual', paymentMethod: 'bank', subtotal: 121, discount: 60.5, delivery: 10, tax: 10.5, bonusSpent: 500, total: 65.5 }
const staffOrder = { ...order, discount: 0, delivery: 0, bonusSpent: 0, tax: 0, total: 121 }
// Placed under the stage 3 rules: goods 21.00, discount line -10.50, delivery 1.74, points -0.87.
const linesOrder = { ...order, vatModel: 'lines', items: [{ id: 'p1', title: 'Item', price: 121, quantity: 1 }], tax: 11.37 }
const imported = { ...goods, paymentMethod: 'Payments.CheckMoneyOrder', subtotal: 100, discount: 0, delivery: 0, tax: 21, total: 121 }

const screens = {
  'the order page': (values: object) => {
    page.current = {
      t, language: 'en', order: values, locale: 'en-US', formatCurrency: euro, timelineSteps: [], currentStatusIndex: 0, status: 'pending',
      ...Object.fromEntries(['getDeliveryLabel', 'getPaymentLabel', 'getStatusLabel', 'getStatusClasses', 'getPaymentStatusLabel', 'getPaymentStatusClasses'].map((name) => [name, () => ''])),
    }
    return renderToStaticMarkup(createElement(OrderPage, { params: Promise.resolve({ id: 'o1' }), searchParams: Promise.resolve({}) }))
  },
  'the admin order': (values: object) => renderToStaticMarkup(createElement(OrderListItem, {
    order: values,
    state: {
      getOrderStatus: () => 'pending', getOrderNote: () => '', noteDrafts: {}, locale: 'en-US',
      expandedOrders: new Set(['o1']), selectedIds: new Set(), paymentSavingIds: new Set(), statusSavingIds: new Set(),
    },
  } as unknown as Parameters<typeof OrderListItem>[0])),
}

describe.each(Object.entries(screens))('VAT on %s', (_, render) => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined))

  it.each([
    ['an order with discount, delivery and points', order, 10.5],
    ['an order staff entered, stored without VAT', staffOrder, 21],
  ])('stands below the total as a part of the goods: %s', (__, values, vat) => {
    const html = text(render(values))
    const total = html.indexOf(`|${euro(values.total)}|`, html.search(/\|Total:?\|/))
    expect(total).toBeGreaterThan(0)
    expect(html.indexOf(`|Incl. VAT 21% on goods|${euro(vat)}|`)).toBeGreaterThan(total)
    expect(html).not.toContain('Tax (VAT)')
  })

  it('stands below the total as the VAT of every line of an order placed under the stage 3 rules', () => {
    const html = text(render(linesOrder))
    const total = html.indexOf(`|${euro(linesOrder.total)}|`, html.search(/\|Total:?\|/))
    expect(total).toBeGreaterThan(0)
    expect(html.indexOf(`|Incl. VAT 21%|${euro(11.37)}|`)).toBeGreaterThan(total)
    expect(html).not.toContain('on goods')
    expect(html).not.toContain('Tax (VAT)')
  })

  it('keeps zero historical VAT after the provider changes and renders the stored total', () => {
    const values = { ...imported, paymentProvider: 'manual', subtotal: 100.03, discount: 0.02, delivery: 5.07, tax: 0, total: 105.08 }
    const html = text(render(values))
    expect(html).not.toContain('Incl. VAT')
    expect(html).toContain(euro(values.subtotal))
    expect(html).toContain(euro(values.discount))
    expect(html).toContain(euro(values.delivery))
    expect(html).toContain(euro(values.total))
    expect(Math.round(values.subtotal * 100) - Math.round(values.discount * 100) + Math.round(values.delivery * 100)).toBe(Math.round(values.total * 100))
  })

  it('stays above the total of an imported order, where it is added', () => {
    const html = text(render(imported))
    const vat = html.search(/\|Tax \(VAT\):?\|/)
    expect(vat).toBeGreaterThan(0)
    expect(html.search(/\|Total:?\|/)).toBeGreaterThan(vat)
    expect(html).not.toContain('Incl. VAT')
  })
})

describe('profit of an order on the admin screen', () => {
  const profit = (values: object) => text(renderToStaticMarkup(createElement(OrderListItem, {
    order: values,
    state: {
      getOrderStatus: () => 'pending', getOrderNote: () => '', noteDrafts: {}, locale: 'en-US',
      expandedOrders: new Set(['o1']), selectedIds: new Set(), paymentSavingIds: new Set(), statusSavingIds: new Set(),
    },
  } as unknown as Parameters<typeof OrderListItem>[0]))).match(/\|Profit\|([^|]+)\|/)?.[1]
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined))

  it.each([
    // 65.50 less the goods VAT and the delivery.
    ['placed before the stage 3 rules', order, 45],
    ['staff entered, stored without VAT', staffOrder, 100],
    // 65.50 less 11.37 VAT and the delivery less its 1.74 VAT, which is already in the 11.37.
    ['placed under the stage 3 rules', linesOrder, 45.87],
  ])('is the total less the VAT and the delivery: %s', (_, values, expected) => {
    expect(profit(values)).toBe(euro(expected))
  })
})

describe('VAT on the invoice of a company', () => {
  const render = (amounts: Pick<Invoice, 'subtotal' | 'taxAmount' | 'total' | 'vatSnapshot'>) => text(renderToStaticMarkup(createElement(InvoiceViewer, {
    onClose: vi.fn(),
    invoice: { id: 'i1', invoiceNumber: 'INV-1', companyId: 'c1', orderId: 'o1', taxRate: 21, status: 'issued', issuedDate: new Date(0), dueDate: new Date(0), paymentRecords: [], paidAmount: 0, remainingAmount: amounts.total, ...amounts } as Invoice,
  })))

  it('stands below the total, and the rows above add up to it', () => {
    expect(render({ subtotal: 121, taxAmount: 10.5, total: 65.5 })).toContain(
      `|Items incl. VAT:|${euro(121)}|Delivery, discounts and points:|${euro(-55.5)}|Total to pay:|${euro(65.5)}|VAT 21% recorded at issuance:|${euro(10.5)}|`)
  })

  it('distinguishes issued goods and lines snapshots and displays a zero tax', () => {
    const old = render({ subtotal: 121, taxAmount: 10.5, total: 65.5,
      vatSnapshot: { model: 'goods', goodsWithoutVat: 50, discount: 60.5, delivery: 10, bonusEuros: 5 } })
    expect(old).toContain('Incl. VAT 21% on goods:')
    const modern = render({ subtotal: 121, taxAmount: 11.37, total: 65.5,
      vatSnapshot: { model: 'lines', goodsWithoutVat: 54.13, discount: 60.5, delivery: 10, bonusEuros: 5,
        breakdown: storedVatBreakdown({ ...linesOrder, vatModel: 'lines' }) } })
    expect(modern).toContain('Total excl. VAT:')
    expect(modern).toContain('Incl. VAT 21%:')
    const zero = render({ subtotal: 121, taxAmount: 0, total: 0,
      vatSnapshot: { model: 'lines', goodsWithoutVat: 0, discount: 0, delivery: 0, bonusEuros: 121 } })
    expect(zero).toContain('Incl. VAT 21%:|'+euro(0))
  })

  it('has no adjustment row when goods are the whole total', () => {
    expect(render({ subtotal: 121, taxAmount: 21, total: 121 })).toContain(`|Items incl. VAT:|${euro(121)}|Total to pay:|${euro(121)}|`)
  })
})
