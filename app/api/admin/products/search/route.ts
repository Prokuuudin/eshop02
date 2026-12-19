import { NextRequest, NextResponse } from 'next/server'
import { logApiError } from '@/lib/observability'
import { requireAdmin, requireAdminPermission } from '@/lib/server-auth'
import { errorResponse, successResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { toNum } from '@/lib/decimal'
import { Prisma } from '@/generated/prisma/client'
import type { VariantGroup } from '@/data/products'
import { asSpecs, getVariantGroups, getVariantParentId, isVariantParent } from '@/lib/product-variants'

export const runtime = 'nodejs'

export type AdminProductSearchItem = {
  id: string
  title: string
  brand: string
  image: string | null
  isActive: boolean
  sku: string | null
  price: number
  stock: number
  /** Text options staff choose when they add the product to an order. */
  variantGroups?: VariantGroup[]
}

/** A parent of linked shades is never sold itself, so it offers no options here. */
const textVariantGroups = (technicalSpecs: unknown): VariantGroup[] | undefined => {
  const product = { technicalSpecs: asSpecs(technicalSpecs) }
  return isVariantParent(product) ? undefined : getVariantGroups(product)
}

const toItem = (p: {
  id: string
  title: string
  brand: string
  image: string | null
  isActive: boolean
  sku: string | null
  price: Prisma.Decimal | number
  stock: number
  technicalSpecs: unknown
}): AdminProductSearchItem => ({
  id: p.id,
  title: p.title,
  brand: p.brand,
  image: p.image,
  isActive: p.isActive,
  sku: p.sku,
  price: toNum(p.price),
  stock: p.stock,
  variantGroups: textVariantGroups(p.technicalSpecs),
})

const selectFields = {
  id: true,
  title: true,
  brand: true,
  image: true,
  isActive: true,
  sku: true,
  price: true,
  stock: true,
  technicalSpecs: true,
} as const

export type AdminProductSkuMatch = {
  id: string
  title: string
  sku: string | null
  isActive: boolean
  stock: number
  variantParentId: string | null
}

// Лёгкий поиск товаров для пикеров админки:
//   ?q=<текст>   — поиск по названию/бренду/ID (до 20 результатов)
//   ?ids=1,2,3   — резолв конкретных ID в название/картинку (для чипов уже выбранных)
//   ?skus=A,B    — точные SKU (без учёта регистра, до 100) для привязки опций вариантов к складским товарам
export async function GET(req: NextRequest): Promise<Response> {
  const { searchParams } = new URL(req.url)
  const skusParam = searchParams.get('skus')?.trim()
  const __gate = skusParam ? await requireAdminPermission('catalog.update') : await requireAdmin()
  if (__gate instanceof NextResponse) return __gate

  try {
    const q = searchParams.get('q')?.trim()
    const idsParam = searchParams.get('ids')?.trim()

    if (skusParam) {
      const skus = [...new Set(skusParam.split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 100)
      const rows = await prisma.product.findMany({
        where: { isDeleted: false, OR: skus.map((sku) => ({ sku: { equals: sku, mode: 'insensitive' as const } })) },
        select: { id: true, title: true, sku: true, isActive: true, stock: true, technicalSpecs: true },
      })
      const products: AdminProductSkuMatch[] = rows.map(({ technicalSpecs, ...row }) => ({
        ...row,
        variantParentId: getVariantParentId({ technicalSpecs: technicalSpecs as Record<string, string> | null }) ?? null,
      }))
      return successResponse({ products })
    }

    if (idsParam) {
      const ids = idsParam.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100)
      const rows = await prisma.product.findMany({
        where: { id: { in: ids }, isDeleted: false },
        select: selectFields,
      })
      return successResponse({ products: rows.map(toItem) })
    }

    if (!q) return successResponse({ products: [] })

    const rows = await prisma.product.findMany({
      where: {
        isDeleted: false,
        OR: [
          { title: { contains: q, mode: 'insensitive' } },
          { titleEn: { contains: q, mode: 'insensitive' } },
          { titleLv: { contains: q, mode: 'insensitive' } },
          { brand: { contains: q, mode: 'insensitive' } },
          { id: { startsWith: q } },
          { sku: { contains: q, mode: 'insensitive' } },
        ],
      },
      orderBy: [{ isActive: 'desc' }, { title: 'asc' }],
      take: 20,
      select: selectFields,
    })
    return successResponse({ products: rows.map(toItem) })
  } catch (error) {
    logApiError("Admin product search error:", error)
    return errorResponse('Internal server error', 500)
  }
}



