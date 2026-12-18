type RevenuePoint = { label: string; value: number }
type RevenueChartGeometry = {
  max: number
  height: number
  barWidth: number
  gap: number
  width: number
}

export function getRevenueChartGeometry(data: RevenuePoint[]): RevenueChartGeometry {
  const max = Math.max(...data.map((point) => point.value), 1)
  const height = 140
  const barWidth = Math.max(8, Math.min(36, Math.floor(560 / Math.max(data.length, 1)) - 4))
  const gap = Math.max(2, Math.floor(560 / Math.max(data.length, 1)) - barWidth)
  const width = Math.max(560, data.length * (barWidth + gap) + 40)
  return { max, height, barWidth, gap, width }
}

type RevenueBarChartProps = { data: RevenuePoint[]; locale: string; unit?: 'euro' | 'count'; color?: string }

export default function RevenueBarChart({ data, locale, unit = 'euro', color = '#6366f1' }: RevenueBarChartProps): React.ReactElement {
  const { max, height, barWidth, gap, width } = getRevenueChartGeometry(data)
  // Bars of a long period are narrower than their labels: name every n-th day, counted from the last one.
  const labelStep = data.length > 31 ? Math.ceil(data.length / 15) : 1

  const axisLabel = (value: number): string => {
    if (unit === 'euro') return value === 0 ? '0' : `€${Math.round(value).toLocaleString(locale)}`
    return Number.isInteger(value) ? value.toLocaleString(locale) : ''
  }
  const pointLabel = (value: number): string =>
    unit === 'euro' ? `€${value.toLocaleString(locale, { minimumFractionDigits: 2 })}` : value.toLocaleString(locale)

  return (
    <div className="overflow-x-auto">
      <svg width={width} height={height + 48} className="block">
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
          const y = 8 + (height - 8) * (1 - fraction)
          return (
            <g key={fraction}>
              <line x1={32} x2={width - 8} y1={y} y2={y} stroke="#e5e7eb" strokeWidth={1} />
              <text x={28} y={y + 4} textAnchor="end" fontSize={9} fill="#9ca3af">
                {axisLabel(max * fraction)}
              </text>
            </g>
          )
        })}
        {data.map((point, index) => {
          const barHeight = point.value > 0 ? Math.max(2, (point.value / max) * (height - 16)) : 0
          const x = 32 + index * (barWidth + gap)
          const y = height - barHeight + 8
          return (
            <g key={`${point.label}-${index}`}>
              <title>{pointLabel(point.value)}</title>
              <rect x={x} y={y} width={barWidth} height={barHeight} rx={3} fill={color} opacity={0.85} />
              {(data.length - 1 - index) % labelStep === 0 && (
                <text
                  x={x + barWidth / 2}
                  y={height + 24}
                  textAnchor="middle"
                  fontSize={9}
                  fill="#6b7280"
                  transform={data.length > 10 ? `rotate(-35,${x + barWidth / 2},${height + 24})` : undefined}
                >
                  {point.label}
                </text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
