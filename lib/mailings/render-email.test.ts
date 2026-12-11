import { describe, expect, it } from 'vitest'
import { OPEN_LINK_TEXT, UNSUBSCRIBE_TEXT, renderBroadcastEmail, renderNotificationEmail, renderVars } from './render-email'

const unsubUrl = 'https://shop.test/api/newsletter/unsubscribe?email=a%40b.lv&token=signed'

describe('renderVars', () => {
  it('replaces known placeholders and keeps unknown ones', () => {
    expect(renderVars('Hi {first_name} {middle}', { first_name: 'Anna' })).toBe('Hi Anna {middle}')
  })
})

describe('renderBroadcastEmail', () => {
  it('escapes the body, keeps line breaks and ends with the approved unsubscribe footer', () => {
    const { html, text } = renderBroadcastEmail({ body: 'Hello <b>Anna</b>\nLine 2', banner: null, unsubUrl })
    expect(html).toContain('Hello &lt;b&gt;Anna&lt;/b&gt;<br>Line 2')
    expect(html).toContain('>Отписаться от рекламных писем</a> / ')
    expect(html).toContain('>Unsubscribe from marketing emails</a> / ')
    expect(html).toContain('>Atteikties no reklāmas e-pastiem</a>')
    expect(html).toContain('token=signed')
    expect(html).not.toContain('<img')
    expect(text).toBe(`Hello <b>Anna</b>\nLine 2\n\n${UNSUBSCRIBE_TEXT}: ${unsubUrl}`)
  })

  it('places a linked banner after the body and before the footer, escaped', () => {
    const banner = { src: 'https://shop.test/api/media/broadcast-banner-x.png', alt: 'A "B" <C>', link: 'https://shop.test/o?a=1&b=2' }
    const { html, text } = renderBroadcastEmail({ body: 'Body', banner, unsubUrl })
    expect(html).toContain('<a href="https://shop.test/o?a=1&amp;b=2"><img src="https://shop.test/api/media/broadcast-banner-x.png" alt="A &quot;B&quot; &lt;C&gt;"')
    expect(html.indexOf('<img')).toBeGreaterThan(html.indexOf('Body'))
    expect(html.indexOf('token=signed')).toBeGreaterThan(html.indexOf('<img'))
    expect(text.split('\n\n')).toEqual(['Body', banner.alt, banner.link, `${UNSUBSCRIBE_TEXT}: ${unsubUrl}`])
  })

  it('renders an unlinked banner as a plain image', () => {
    const { html } = renderBroadcastEmail({ body: 'Body', banner: { src: '/api/media/x.png', alt: 'x', link: '' }, unsubUrl })
    expect(html).toContain('<div style="margin-top:20px"><img src="/api/media/x.png"')
  })
})

describe('renderNotificationEmail', () => {
  it('has no unsubscribe footer for a non-promo notification', () => {
    const { html, text } = renderNotificationEmail({ title: 'T <1>', message: 'M & N', type: 'info', link: 'https://shop.test/orders', unsubUrl: null })
    expect(html).toContain('<h2>T &lt;1&gt;</h2><p>M &amp; N</p>')
    expect(html).toContain('<a href="https://shop.test/orders">Открыть / Open / Atvērt</a>')
    expect(html).not.toContain('Unsubscribe')
    expect(text).toBe('T <1>\n\nM & N\n\nОткрыть / Open / Atvērt: https://shop.test/orders')
  })

  it('adds the same unsubscribe footer as broadcasts to promo', () => {
    const { html, text } = renderNotificationEmail({ title: 'Sale', message: 'M', type: 'promo', link: null, unsubUrl })
    expect(html).toContain('border-left:4px solid #7c3aed')
    expect(html).toContain('>Отписаться от рекламных писем</a>')
    expect(html).not.toContain(OPEN_LINK_TEXT)
    expect(text.endsWith(`${UNSUBSCRIBE_TEXT}: ${unsubUrl}`)).toBe(true)
  })
})
