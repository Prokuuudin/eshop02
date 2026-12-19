import { create } from 'zustand'
import { DECIDED_STATUSES, type PreliminaryReason, type RefundBlock, type ReturnRefund } from '@/lib/return-refund'

export type ReturnStatus = 'pending' | 'approved' | 'rejected' | 'refunded' | 'completed'

export type ReturnReason =
  | 'defective'
  | 'wrong_item'
  | 'changed_mind'
  | 'not_as_described'
  | 'damaged'
  | 'other'

export const RETURN_REASON_LABELS: Record<ReturnReason, string> = {
  defective: 'Брак / неисправность',
  wrong_item: 'Не тот товар',
  changed_mind: 'Передумал',
  not_as_described: 'Не соответствует описанию',
  damaged: 'Повреждение при доставке',
  other: 'Другое',
}

export function getReturnReasonLabels(language: 'ru' | 'en' | 'lv'): Record<ReturnReason, string> {
  if (language === 'en') return {
    defective: 'Defective / malfunctioning', wrong_item: 'Wrong item', changed_mind: 'Changed mind',
    not_as_described: 'Not as described', damaged: 'Damaged in delivery', other: 'Other',
  }
  if (language === 'lv') return {
    defective: 'Brāķis / bojājums', wrong_item: 'Nepareiza prece', changed_mind: 'Pārdomāja',
    not_as_described: 'Neatbilst aprakstam', damaged: 'Bojāts piegādes laikā', other: 'Cits',
  }
  return RETURN_REASON_LABELS
}

export interface ReturnItem {
  productId: string
  /** Order line of the product; tells its variants apart. */
  lineKey?: string
  title: string
  quantity: number
  price: number
  image?: string
}

export interface ReturnRequest {
  id: string
  orderId: string
  createdAt: Date
  status: ReturnStatus
  reason: ReturnReason
  comment?: string
  items: ReturnItem[]
  refundAmount: number
  /** Staff only: the order does not tell which goods were discounted, so the amount is an estimate. */
  refundPreliminary?: boolean
  firstName: string
  lastName: string
  email: string
  phone: string
  resolution?: string
  resolvedAt?: Date
}

/** What staff confirmed about the money of a return (see PATCH /api/returns/:id). */
export type ReturnDecision = { confirmedRefundAmount?: number; withoutRefund?: true; reason?: string }
export type ReturnDecisionResult = { ok: boolean; error?: string; refund?: ReturnRefund }

type ReturnsStore = {
  returns: ReturnRequest[]
  addReturn: (r: ReturnRequest) => Promise<{ ok: boolean; error?: string }>
  setReturnStatus: (id: string, status: ReturnStatus, resolution?: string, decision?: ReturnDecision) => Promise<ReturnDecisionResult>
  getReturn: (id: string) => ReturnRequest | undefined
  setReturns: (returns: ReturnRequest[]) => void
}

const toRequestItem = ({ productId, lineKey, quantity }: Pick<ReturnItem, 'productId' | 'lineKey' | 'quantity'>) => (
  { productId, ...(lineKey ? { lineKey } : {}), quantity })

/** What the server would refund for these lines now; creates nothing. */
export async function previewReturnRefund(
  orderId: string,
  items: ReadonlyArray<Pick<ReturnItem, 'productId' | 'lineKey' | 'quantity'>>,
  signal?: AbortSignal,
): Promise<{ ok: true; refundAmount: number; preliminary?: boolean; preliminaryReason?: PreliminaryReason; blocked?: RefundBlock } | { ok: false; error?: string }> {
  try {
    const response = await fetch('/api/returns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The reason is required by the request format and does not change the amount.
      body: JSON.stringify({ orderId, reason: 'other', items: items.map(toRequestItem), preview: true }),
      signal,
    })
    const body = (await response.json().catch(() => null)) as { refundAmount?: unknown; preliminary?: boolean; preliminaryReason?: PreliminaryReason; blocked?: RefundBlock; error?: string } | null
    return response.ok && typeof body?.refundAmount === 'number'
      ? {
          ok: true, refundAmount: body.refundAmount,
          ...(body.preliminary ? { preliminary: true, preliminaryReason: body.preliminaryReason } : {}), ...(body.blocked ? { blocked: body.blocked } : {}),
        } : { ok: false, error: body?.error }
  } catch {
    return { ok: false }
  }
}

export const useReturnsStore = create<ReturnsStore>()((set, get) => ({
  returns: [],

  addReturn: async (r) => {
    const previous = get().returns
    set({ returns: [r, ...previous] })
    try {
      const res = await fetch('/api/returns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // id is generated server-side — do not send it
        body: JSON.stringify({
          orderId: r.orderId,
          reason: r.reason,
          comment: r.comment,
          items: r.items.map(toRequestItem),
          firstName: r.firstName,
          lastName: r.lastName,
          phone: r.phone,
        }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        set({ returns: previous })
        return { ok: false, error: body?.error }
      }
      // Swap the optimistic entry's temp id for the server-assigned one so
      // admin PATCHes and detail lookups hit the real record.
      const body = (await res.json().catch(() => null)) as { returnId?: string; refundAmount?: number } | null
      if (body?.returnId) {
        set((state) => ({
          returns: state.returns.map((item) => (item.id === r.id
            ? { ...item, id: body.returnId!, refundAmount: body.refundAmount ?? item.refundAmount } : item)),
        }))
      }
      return { ok: true }
    } catch {
      set({ returns: previous })
      return { ok: false }
    }
  },

  setReturnStatus: async (id, status, resolution, decision) => {
    const previous = get().returns
    set((state) => ({
      returns: state.returns.map((r) =>
        r.id === id
          ? {
              ...r,
              status,
              ...(resolution !== undefined ? { resolution } : {}),
              ...(status !== 'pending' ? { resolvedAt: new Date() } : {}),
            }
          : r
      ),
    }))
    const resolvedAt = status !== 'pending' ? new Date().toISOString() : null
    try {
        const response = await fetch(`/api/returns/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status, ...(resolution !== undefined ? { resolution } : {}), resolvedAt, ...decision }),
        })
        if (!response.ok) {
          const body = await response.json().catch(() => null) as { error?: string; refund?: ReturnRefund } | null
          set({ returns: previous })
          return { ok: false, error: body?.error, ...(body?.refund ? { refund: body.refund } : {}) }
        }
        const body = await response.json().catch(() => null) as { return?: ServerReturnRow } | null
        if (body?.return) {
          const saved = mapServerReturn(body.return)
          // Once decided, the amount is final.
          set((state) => ({ returns: state.returns.map((item) => item.id !== id ? item
            : { ...saved, refundPreliminary: DECIDED_STATUSES.includes(saved.status) ? undefined : item.refundPreliminary }) }))
        }
    } catch {
      set({ returns: previous })
      return { ok: false }
    }
    return { ok: true }
  },

  getReturn: (id) => get().returns.find((r) => r.id === id),

  setReturns: (returns) => set({ returns }),
}))

/** Raw shape returned by GET /api/returns and /api/returns/:id (dates as ISO strings). */
type ServerReturnRow = {
  id: string
  orderId: string
  createdAt: string
  status: string
  reason: string
  comment?: string | null
  items: unknown
  refundAmount: number
  refundPreliminary?: boolean
  firstName: string
  lastName: string
  email: string
  phone: string
  resolution?: string | null
  resolvedAt?: string | null
}

/**
 * Maps a DB row to the store's shape. The server only persists {productId, quantity}
 * per item (see /api/returns POST) — title/price/image are best-effort display fallbacks,
 * not authoritative order data.
 */
export function mapServerReturn(row: ServerReturnRow): ReturnRequest {
  const rawItems = Array.isArray(row.items) ? (row.items as Array<Record<string, unknown>>) : []
  return {
    id: row.id,
    orderId: row.orderId,
    createdAt: new Date(row.createdAt),
    status: row.status as ReturnStatus,
    reason: row.reason as ReturnReason,
    comment: row.comment ?? undefined,
    items: rawItems.map((i) => ({
      productId: String(i.productId ?? ''),
      lineKey: typeof i.lineKey === 'string' ? i.lineKey : undefined,
      title: typeof i.title === 'string' ? i.title : String(i.productId ?? ''),
      quantity: typeof i.quantity === 'number' ? i.quantity : 0,
      price: typeof i.price === 'number' ? i.price : 0,
      image: typeof i.image === 'string' ? i.image : undefined,
    })),
    refundAmount: row.refundAmount,
    ...(row.refundPreliminary ? { refundPreliminary: true } : {}),
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    resolution: row.resolution ?? undefined,
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt) : undefined,
  }
}
