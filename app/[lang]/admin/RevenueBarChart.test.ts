import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import RevenueBarChart, { getRevenueChartGeometry } from './RevenueBarChart'

describe('getRevenueChartGeometry', () => {
  it('keeps an empty chart at its minimum dimensions', () => {
    expect(getRevenueChartGeometry([])).toEqual({
      max: 1,
      height: 140,
      barWidth: 36,
      gap: 524,
      width: 560,
    })
  })

  it('uses the largest revenue value as the scale', () => {
    const geometry = getRevenueChartGeometry([
      { label: '01.01', value: 25 },
      { label: '02.01', value: 80 },
    ])

    expect(geometry.max).toBe(80)
    expect(geometry.width).toBe(600)
  })

  it('expands for dense datasets while preserving readable bars', () => {
    const points = Array.from({ length: 100 }, (_, index) => ({ label: String(index), value: index }))
    const geometry = getRevenueChartGeometry(points)

    expect(geometry.barWidth).toBe(8)
    expect(geometry.gap).toBe(2)
    expect(geometry.width).toBe(1040)
  })
})

describe('RevenueBarChart', () => {
  const render = (values: number[], options: { unit?: 'euro' | 'count'; color?: string } = {}): string => renderToStaticMarkup(createElement(RevenueBarChart, {
    data: values.map((value, index) => ({ label: `d${index}`, value })), locale: 'en-US', ...options,
  }))

  it('draws no bar for a day without sales but keeps its place and label', () => {
    const html = render([10, 0, 5])
    expect(html).toContain('d1</text>')
    expect(html.match(/<rect[^>]*height="0"/g)).toHaveLength(1)
    expect(html.match(/<rect/g)).toHaveLength(3)
  })

  it('thins out the labels of a long period, always naming the last day', () => {
    const html = render(Array.from({ length: 90 }, () => 1))
    const labels = [...html.matchAll(/>(d\d+)<\/text>/g)].map((match) => match[1])
    expect(labels.length).toBeLessThanOrEqual(15)
    expect(labels.at(-1)).toBe('d89')
  })

  it('shows money in euro by default', () => {
    const html = render([80])
    expect(html).toContain('<title>€80.00</title>')
    expect(html).toContain('>€40</text>')
  })

  it('shows quantities without a currency and without fractional marks on the axis', () => {
    const html = render([0, 2], { unit: 'count', color: '#3b82f6' })
    expect(html).not.toContain('€')
    expect(html).toContain('<title>2</title>')
    expect(html).toContain('fill="#3b82f6"')
    const axis = [...html.matchAll(/text-anchor="end"[^>]*>([^<]*)<\/text>/g)].map((match) => match[1])
    expect(axis).toEqual(['0', '', '1', '', '2'])
  })
})
