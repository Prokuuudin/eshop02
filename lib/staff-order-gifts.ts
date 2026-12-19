import 'server-only'
import { isPriceableCart, PricingComplexityError } from '@/lib/cart-limits'
import { prisma } from '@/lib/prisma'
import { evaluateGiftCampaigns, isBuyXGetYEnabled, type CampaignResult } from '@/lib/promo-campaigns'
import { resolveLineItems } from '@/lib/server-pricing'

/** Free units of a staff-entered order, calculated at the unit prices staff typed. */
export async function evaluateStaffOrderGifts(
  items: ReadonlyArray<{ id: string; quantity: number; unitPrice: number }>,
  db: Parameters<typeof resolveLineItems>[1] = prisma,
): Promise<CampaignResult> {
  if (!isBuyXGetYEnabled()) return { discount: 0, eligibleAmount: 0, freeShipping: false }
  if (!isPriceableCart(items)) throw new PricingComplexityError()
  const resolved = await resolveLineItems(items.map(({ id, quantity }) => ({ id, quantity })), db)
  return evaluateGiftCampaigns(resolved.map((item, index) => ({ ...item, price: items[index].unitPrice })), db ?? prisma)
}
