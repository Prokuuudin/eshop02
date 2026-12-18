import { NextRequest, NextResponse } from 'next/server'
import { getAbcAnalysis, type AbcGrade, type AbcPeriod, type XyzGrade } from '@/lib/admin/analytics-metrics'
import { logApiError } from '@/lib/observability'
import { requireAdminPermission } from '@/lib/server-auth'

const oneOf = <T extends string>(value: string | null, allowed: readonly T[]): T | null => allowed.find((item) => item === value) ?? null

const CSV_HEADER = ['Product ID', 'Title', 'Brand', 'Units sold (net of returns)', 'Goods value, EUR', 'Share of goods value', 'Cumulative share', 'ABC', 'XYZ', 'Variation coefficient']
const CSV_LIMIT = 100_000

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireAdminPermission('orders.read')
    if (user instanceof NextResponse) return user

    const params = req.nextUrl.searchParams
    const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
    const pageSize = Math.min(100, Math.max(10, Number.parseInt(params.get('pageSize') ?? '25', 10) || 25))
    const period = oneOf<AbcPeriod>(params.get('period'), ['30d', '90d', '365d', 'all']) ?? 'all'
    const exportCsv = params.get('export') === 'csv'

    const analysis = await getAbcAnalysis({
      period,
      grade: oneOf<AbcGrade>(params.get('grade'), ['A', 'B', 'C']),
      xyz: oneOf<XyzGrade>(params.get('xyz'), ['X', 'Y', 'Z']),
      search: params.get('search')?.trim() ?? '',
      limit: exportCsv ? CSV_LIMIT : pageSize,
      offset: exportCsv ? 0 : (page - 1) * pageSize,
    })

    if (exportCsv) {
      const csv = [
        CSV_HEADER,
        ...analysis.rows.map((row) => [row.id, row.title, row.brand, row.qty, row.goodsValue, row.share, row.cumShare, row.grade, row.xyzGrade ?? 'insufficient data', row.variationCoeff ?? '']),
      ].map((values) => values.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n')
      return new NextResponse(`\uFEFF${csv}`, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="abc-analysis-${period}.csv"` } })
    }
    return NextResponse.json({ ...analysis, page, pageSize, period })
  } catch (e) {
    logApiError('[admin/analytics/abc GET]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
