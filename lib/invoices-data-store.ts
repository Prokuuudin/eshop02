import 'server-only'
import { prisma } from '@/lib/prisma'
import type { Invoice as PrismaInvoice } from '@/generated/prisma/client'
import type { Invoice, PaymentRecord } from '@/lib/invoices-store'
import { toNum } from '@/lib/decimal'
import { isDeepStrictEqual } from 'node:util'
import { mapDbToServerOrder } from '@/lib/orders-data-mapping'
import type { ServerOrder } from '@/lib/orders-data-types'

function mapDbToInvoice(row: PrismaInvoice): Invoice {
  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    companyId: row.companyId,
    orderId: row.orderId,
    subtotal: toNum(row.subtotal),
    taxRate: row.taxRate,
    taxAmount: toNum(row.taxAmount),
    vatSnapshot: (row.vatSnapshot as Invoice['vatSnapshot']) ?? undefined,
    total: toNum(row.total),
    status: row.status as Invoice['status'],
    issuedDate: row.issuedDate,
    dueDate: row.dueDate,
    paidDate: row.paidDate ?? undefined,
    paymentRecords: (row.paymentRecords as unknown as PaymentRecord[]) ?? [],
    paidAmount: toNum(row.paidAmount),
    remainingAmount: toNum(row.remainingAmount),
    notes: row.notes ?? undefined,
    items: row.items as Invoice['items'],
  }
}

export async function getInvoicesByCompany(companyId: string): Promise<Invoice[]> {
  const rows = await prisma.invoice.findMany({
    where: { companyId },
    orderBy: { issuedDate: 'desc' },
  })
  return rows.map(mapDbToInvoice)
}

export async function getInvoiceById(id: string): Promise<Invoice | null> {
  const row = await prisma.invoice.findUnique({ where: { id } })
  return row ? mapDbToInvoice(row) : null
}

export async function getInvoiceByOrder(orderId: string): Promise<Invoice | null> {
  const row = await prisma.invoice.findFirst({ where: { orderId } })
  return row ? mapDbToInvoice(row) : null
}

export class InvoiceOrderChangedError extends Error {
  constructor() {
    super('Order changed before invoice issuance')
    this.name = 'InvoiceOrderChangedError'
  }
}

export async function createInvoiceInDb(invoice: Omit<Invoice, 'paymentRecords' | 'paidAmount' | 'remainingAmount'> & { id: string }, expectedOrder: ServerOrder): Promise<Invoice> {
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${invoice.orderId} FOR SHARE`
    const current = await tx.order.findUnique({ where: { id: invoice.orderId } })
    if (!current) throw new InvoiceOrderChangedError()
    const actual = mapDbToServerOrder(current)
    const snapshot = ({ vatModel, subtotal, tax, discount, delivery, bonusSpent, total, items, companyId, userId, email }: ServerOrder) =>
      ({ vatModel, subtotal, tax, discount, delivery, bonusSpent, total, items, companyId, userId, email })
    if (!isDeepStrictEqual(snapshot(actual), snapshot(expectedOrder))) throw new InvoiceOrderChangedError()

    return tx.invoice.create({
      data: {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        companyId: invoice.companyId,
        orderId: invoice.orderId,
        subtotal: invoice.subtotal,
        taxRate: invoice.taxRate,
        taxAmount: invoice.taxAmount,
        vatSnapshot: invoice.vatSnapshot ?? undefined,
        total: invoice.total,
        status: invoice.status,
        issuedDate: new Date(invoice.issuedDate),
        dueDate: new Date(invoice.dueDate),
        paidDate: invoice.paidDate ? new Date(invoice.paidDate) : null,
        paymentRecords: [],
        paidAmount: 0,
        remainingAmount: invoice.total,
        notes: invoice.notes ?? null,
        items: invoice.items ? (invoice.items as unknown as object[]) : undefined,
      },
    })
  })
  return mapDbToInvoice(row)
}

export async function updateInvoiceInDb(id: string, updates: Partial<Invoice>): Promise<Invoice | null> {
  const existing = await prisma.invoice.findUnique({ where: { id } })
  if (!existing) return null

  const row = await prisma.invoice.update({
    where: { id },
    data: {
      status: updates.status ?? undefined,
      paidDate: updates.paidDate ? new Date(updates.paidDate) : undefined,
      notes: updates.notes ?? undefined,
      paidAmount: updates.paidAmount ?? undefined,
      remainingAmount: updates.remainingAmount ?? undefined,
      paymentRecords: updates.paymentRecords !== undefined
        ? (updates.paymentRecords as object[])
        : undefined,
    },
  })
  return mapDbToInvoice(row)
}

export class InvoicePaymentConflictError extends Error {
  constructor(public readonly code: 'invoice_not_payable' | 'payment_exceeds_remaining') {
    super(code)
    this.name = 'InvoicePaymentConflictError'
  }
}

export async function recordPaymentInDb(invoiceId: string, payment: Omit<PaymentRecord, 'id' | 'date'>): Promise<Invoice | null> {
  return prisma.$transaction(async (tx) => {
    // Serialize reconciliation for one invoice. Route-level balance checks are
    // useful feedback, but cannot prevent two concurrent requests seeing the
    // same balance.
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoiceId} FOR UPDATE`
    const existing = await tx.invoice.findUnique({ where: { id: invoiceId } })
    if (!existing) return null
    if (existing.status !== 'issued') throw new InvoicePaymentConflictError('invoice_not_payable')

    const remainingBeforePayment = toNum(existing.remainingAmount)
    if (payment.amount > remainingBeforePayment) {
      throw new InvoicePaymentConflictError('payment_exceeds_remaining')
    }

    const paymentId = `pay_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`
    const newRecord: PaymentRecord = { ...payment, id: paymentId, date: new Date() }
    const existingRecords = (existing.paymentRecords as unknown as PaymentRecord[]) ?? []
    const paidAmount = toNum(existing.paidAmount) + payment.amount
    const remainingAmount = Math.max(0, remainingBeforePayment - payment.amount)
    const status = remainingAmount <= 0 ? 'paid' : existing.status

    const row = await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        paymentRecords: [...existingRecords, newRecord] as object[],
        paidAmount,
        remainingAmount,
        status,
        paidDate: status === 'paid' ? new Date() : existing.paidDate,
      },
    })
    return mapDbToInvoice(row)
  })
}
