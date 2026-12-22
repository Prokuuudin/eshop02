import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/server-auth', () => ({ getServerUser: vi.fn() }))
vi.mock('@/lib/invoices-data-store', () => ({ getInvoicesByCompany: vi.fn(), createInvoiceInDb: vi.fn(), InvoiceOrderChangedError: class extends Error {} }))
vi.mock('@/lib/orders-data-store', () => ({ getServerOrderById: vi.fn(), canAccessOrder: vi.fn() }))

import { getServerUser } from '@/lib/server-auth'
import { createInvoiceInDb, getInvoicesByCompany } from '@/lib/invoices-data-store'
import { canAccessOrder, getServerOrderById } from '@/lib/orders-data-store'
import { GET, POST } from './route'

const request = (url: string, body?: unknown) => new NextRequest(url, body === undefined ? undefined : {
  method: 'POST', body: JSON.stringify(body),
})

describe('/api/invoices tenant and money boundaries', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects reading another company invoice list', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ platformRole: 'customer', companyId: 'company-a' } as never)
    const response = await GET(request('https://shop.test/api/invoices?companyId=company-b'))
    expect(response.status).toBe(403)
    expect(getInvoicesByCompany).not.toHaveBeenCalled()
  })

  it('does not create an invoice for an order the caller cannot access', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ platformRole: 'customer', companyId: 'company-a' } as never)
    vi.mocked(getServerOrderById).mockResolvedValue({ id: 'o1', companyId: 'company-b' } as never)
    vi.mocked(canAccessOrder).mockReturnValue(false)
    const response = await POST(request('https://shop.test/api/invoices', {
      id: 'i1', invoiceNumber: 'INV-1', companyId: 'company-a', orderId: 'o1', total: 0.01,
    }))
    expect(response.status).toBe(403)
    expect(createInvoiceInDb).not.toHaveBeenCalled()
  })

  it.each([
    { paymentMethod: 'Payments.CheckMoneyOrder', paymentProvider: null, tax: 21, total: 121 },
    { paymentMethod: 'Payments.CheckMoneyOrder', paymentProvider: 'manual', tax: 0, total: 100 },
    { paymentMethod: 'DevPartner.Payments.PaySera', paymentProvider: 'manual', tax: 21, total: 121 },
    { paymentMethod: 'unknown', paymentProvider: 'manual', tax: 0, total: 100 },
    { paymentMethod: 'bank', paymentProvider: 'manual', vatModel: 'net', tax: 21, total: 121 },
  ])('refuses direct corporate invoice requests for historical net prices: %o', async (historical) => {
    vi.mocked(getServerUser).mockResolvedValue({ platformRole: 'customer', companyId: 'company-a' } as never)
    vi.mocked(getServerOrderById).mockResolvedValue({
      id: 'o1', subtotal: 100, discount: 0, delivery: 0, items: [], ...historical,
    } as never)
    vi.mocked(canAccessOrder).mockReturnValue(true)
    const response = await POST(request('https://shop.test/api/invoices', {
      id: 'i1', invoiceNumber: 'INV-1', companyId: 'company-a', orderId: 'o1',
      subtotal: 121, taxAmount: 21, total: 121, paymentMethod: 'bank',
    }))
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({
      error: 'historical_order_invoice',
      message: expect.stringContaining('historical net prices'),
    })
    expect(createInvoiceInDb).not.toHaveBeenCalled()
  })

  it('refuses a historical order even when requested by an admin', async () => {
    vi.mocked(getServerUser).mockResolvedValue({ platformRole: 'admin' } as never)
    vi.mocked(getServerOrderById).mockResolvedValue({
      id: 'o1', companyId: 'company-a', paymentMethod: 'Payments.CheckMoneyOrder', paymentProvider: 'manual',
      subtotal: 100, discount: 0, delivery: 0, tax: 0, total: 100, items: [],
    } as never)
    const response = await POST(request('https://shop.test/api/invoices', {
      id: 'i1', invoiceNumber: 'INV-1', companyId: 'company-a', orderId: 'o1',
    }))
    expect(response.status).toBe(422)
    expect(createInvoiceInDb).not.toHaveBeenCalled()
  })

  // The VAT the order shows: of the goods for an order placed before the stage 3 rules (also when staff stored
  // none), of every line for an order placed under them (goods 21.00, discount -1.74, delivery 0.88, points -0.17).
  it.each([['goods', 19.26, 19.26], ['goods', 0, 19.26], ['lines', 19.97, 19.97]])('derives all monetary values and items from the authoritative order (stored VAT %s)', async (vatModel, tax, invoiceVat) => {
    const user = { id: 'u1', email: 'buyer@test.com', platformRole: 'customer', companyId: 'company-a' }
    vi.mocked(getServerUser).mockResolvedValue(user as never)
    vi.mocked(getServerOrderById).mockResolvedValue({
      id: 'o1', companyId: 'company-a', paymentMethod: 'bank', paymentProvider: 'manual',
      subtotal: 121, discount: 10.01, delivery: 5.07, bonusSpent: 100, tax, vatModel, total: 115.06,
      items: [
        { id: 'p1', title: 'Product', price: 60.5, quantity: 2 },
        { id: 'p2', title: 'Chair', price: 0, quantity: 1, variantLabel: 'BASE: BASE XM' },
      ],
    } as never)
    vi.mocked(canAccessOrder).mockReturnValue(true)
    vi.mocked(createInvoiceInDb).mockImplementation(async (invoice) => invoice as never)

    const response = await POST(request('https://shop.test/api/invoices', {
      id: 'i1', invoiceNumber: 'INV-1', companyId: 'company-a', orderId: 'o1',
      subtotal: 0.01, taxRate: 18, taxAmount: 0, total: 0.01, status: 'paid', items: [],
    }))
    expect(response.status).toBe(200)
    expect(createInvoiceInDb).toHaveBeenCalledWith(expect.objectContaining({
      companyId: 'company-a', orderId: 'o1', subtotal: 121, taxRate: 21, taxAmount: invoiceVat, total: 115.06,
      status: 'issued', vatSnapshot: expect.objectContaining({ model: vatModel, discount: 10.01, delivery: 5.07, bonusEuros: 1 }), items: [
        { productId: 'p1', productTitle: 'Product', quantity: 2, unitPrice: 60.5, total: 121 },
        { productId: 'p2', productTitle: 'Chair', variantLabel: 'BASE: BASE XM', quantity: 1, unitPrice: 0, total: 0 },
      ],
    }), expect.objectContaining({ id: 'o1', vatModel }))
    const [{ items }] = vi.mocked(createInvoiceInDb).mock.calls[0]
    expect(items?.[0]).not.toHaveProperty('variantLabel')
  })
})
