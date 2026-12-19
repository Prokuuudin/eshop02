import { PricingComplexityError } from '@/lib/cart-limits'
import { NextRequest, NextResponse } from 'next/server'
import { adminOrderGiftPreviewSchema } from '@/lib/api-schemas'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'
import { evaluateStaffOrderGifts } from '@/lib/staff-order-gifts'

export const runtime = 'nodejs'

// POST /api/admin/orders/gift-preview — free units of a staff order that is being entered.
// Read-only; POST /api/admin/orders calculates them again when the order is saved.
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await requireAdminPermission('orders.update')
  if (user instanceof NextResponse) return user

  const parsed = adminOrderGiftPreviewSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'invalid_items' }, { status: 400 })
  try {
    return NextResponse.json(await evaluateStaffOrderGifts(parsed.data.items))
  } catch (error) {
    if (error instanceof PricingComplexityError) return NextResponse.json({ error: error.message }, { status: 422 })
    logApiError('[admin/orders/gift-preview POST]', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
