import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CampaignHelp from './CampaignHelp'

const languages = [
  {
    code: 'ru',
    headings: ['Как работают промоакции', 'Скидки', 'Товар в подарок', 'Планирование', 'Совместимость', 'Ограничения'],
    disabled: 'Сейчас подарочные акции доступны только как неактивные черновики.',
    unknown: 'Доступность подарочных акций пока не подтверждена.',
  },
  {
    code: 'en',
    headings: ['How promotions work', 'Discounts', 'Buy X, get Y free', 'Scheduling', 'Compatibility', 'Limits'],
    disabled: 'Gift campaigns are currently available as inactive drafts only.',
    unknown: 'Gift campaign availability has not been confirmed yet.',
  },
  {
    code: 'lv',
    headings: ['Kā darbojas akcijas', 'Atlaides', 'Prece dāvanā', 'Plānošana', 'Savietojamība', 'Ierobežojumi'],
    disabled: 'Pašlaik dāvanu akcijas pieejamas tikai kā neaktīvi melnraksti.',
    unknown: 'Dāvanu akciju pieejamība vēl nav apstiprināta.',
  },
]

describe.each(languages)('CampaignHelp ($code)', ({ code, headings, disabled, unknown }) => {
  const l = (ru: string, en: string, lv: string) => code === 'ru' ? ru : code === 'lv' ? lv : en
  const render = (buyXGetYEnabled: boolean | undefined) => renderToStaticMarkup(createElement(CampaignHelp, { l, buyXGetYEnabled }))

  it('renders all localized topics in a collapsed disclosure', () => {
    const html = render(true)
    expect(html).toMatch(/<details class="[^"]+">/)
    expect(html).not.toMatch(/<details[^>]*\bopen(?:=|\s|>)/)
    expect(html).toContain('<summary')
    for (const heading of headings) expect(html).toContain(heading)
    expect(html).toContain('2+1')
    expect(html).toContain('3+1')
    expect(html).not.toContain(disabled)
    expect(html).not.toContain(unknown)
  })

  it('explains draft-only availability when gifts are disabled', () => {
    const html = render(false)
    expect(html).toContain(disabled)
    expect(html).not.toContain(unknown)
  })

  it('does not imply availability when the flag is unknown', () => {
    const html = render(undefined)
    expect(html).toContain(unknown)
    expect(html).not.toContain(disabled)
  })
})
