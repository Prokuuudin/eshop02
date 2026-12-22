import { orderVat, storedVatBreakdown, VAT_RATE } from '@/lib/tax'
import { pointsToEuros } from '@/lib/bonus-program'
import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { getInvoicesByCompany, createInvoiceInDb, InvoiceOrderChangedError } from '@/lib/invoices-data-store'
import { getServerUser } from '@/lib/server-auth'
import { getServerOrderById, canAccessOrder } from '@/lib/orders-data-store'

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const companyId = req.nextUrl.searchParams.get('companyId')
    if (!companyId) return NextResponse.json({ error: 'companyId_required' }, { status: 400 })

    // Non-admins can only read their own company's invoices
    if (user.platformRole !== 'admin' && user.companyId !== companyId) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    const invoices = await getInvoicesByCompany(companyId)
    return NextResponse.json({ invoices })
  } catch (e) {
    logApiError("[invoices GET]", e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    const body = await req.json()
    if (!body.id || !body.invoiceNumber || !body.companyId || !body.orderId) {
      return NextResponse.json({ error: 'missing_fields' }, { status: 400 })
    }

    // Money must come from the authoritative order, never from the client נotherwise a
    // buyer could self-issue an invoice with a fabricated total (e.g. 0.01) at checkout.
    const order = await getServerOrderById(String(body.orderId))
    if (!order) {
      return NextResponse.json({ error: 'order_not_found' }, { status: 400 })
    }

    // The caller must own the referenced order (admins may act for any order).
    if (user.platformRole !== 'admin' && !canAccessOrder(order, user)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    // Bind the invoice to the order's own company, and reject a mismatched claim from a non-admin.
    const companyId = order.companyId ?? user.companyId ?? ''
    if (user.platformRole !== 'admin' && user.companyId !== companyId) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    // Corporate invoices use VAT-inclusive prices. Historical net-price orders
    // retain their original order invoice and cannot be issued in this format.
    const vat = orderVat(order)
    if (!vat.included) {
      return NextResponse.json({
        error: 'historical_order_invoice',
        message: 'A new corporate invoice cannot be issued for an order with historical net prices.',
      }, { status: 422 })
    }

    const breakdown = vat.model === 'lines' ? storedVatBreakdown(order) : undefined
    if (breakdown && (Math.round(breakdown.vat * 100) !== Math.round(order.tax * 100)
      || Math.round(breakdown.gross * 100) !== Math.round(order.total * 100))) {
      return NextResponse.json({ error: 'order_vat_breakdown_mismatch' }, { status: 422 })
    }

    const invoice = await createInvoiceInDb({
      id: String(body.id),
      invoiceNumber: String(body.invoiceNumber),
      companyId,
      orderId: order.id,
      // Authoritative amounts from the order נclient values are ignored.
      subtotal: order.subtotal,
      // The VAT the order shows, under the model it was placed with (lib/tax.ts).
      taxAmount: vat.vat,
      vatSnapshot: {
        model: vat.model === 'lines' ? 'lines' : 'goods',
        goodsWithoutVat: vat.goodsWithoutVat,
        discount: order.discount,
        delivery: order.delivery,
        bonusEuros: pointsToEuros(order.bonusSpent ?? 0),
        ...(breakdown ? { breakdown } : {}),
      },
      total: order.total,
      taxRate: VAT_RATE * 100,
      // A new invoice is always issued; only admins can move it to a settled state later.
      status: 'issued',
      issuedDate: body.issuedDate ? new Date(body.issuedDate) : new Date(),
      dueDate: body.dueDate ? new Date(body.dueDate) : new Date(),
      paidDate: undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      // Line items derived from the order, not trusted from the client.
      items: order.items.map((it) => ({
        productId: it.id,
        productTitle: it.title,
        ...(it.variantLabel ? { variantLabel: it.variantLabel } : {}),
        quantity: it.quantity,
        unitPrice: it.price,
        total: it.price * it.quantity,
      })),
    }, order)
    return NextResponse.json({ invoice })
  } catch (e) {
    if (e instanceof InvoiceOrderChangedError) return NextResponse.json({ error: 'order_changed_retry' }, { status: 409 })
    logApiError("[invoices POST]", e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}





