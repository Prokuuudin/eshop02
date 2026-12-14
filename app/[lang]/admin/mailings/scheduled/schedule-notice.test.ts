import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { awaitingWorker, scheduleActionNotice, type ScheduleAction } from './model'

vi.mock('@/lib/use-admin-locale', () => ({ useAdminLocale: () => ({ l: (ru: string) => ru }) }))
vi.mock('@/components/LocalizedLink', () => ({ default: () => null }))

const pick = (index: number) => (...labels: string[]) => labels[index]
const ACTIONS: ScheduleAction[] = ['created', 'send_now', 'reschedule', 'cancel']

describe('scheduled mailing confirmations', () => {
  it.each([0, 1, 2])('confirms every action in locale %s and names the Riga time where it matters', (index) => {
    for (const action of ACTIONS) {
      const text = scheduleActionNotice(action, '2026-12-15T10:30', pick(index))
      expect(text.length).toBeGreaterThan(20)
      expect(text.includes('2026-12-15 10:30')).toBe(action === 'created' || action === 'reschedule')
    }
  })

  it('tells the operator the send happens later without the page', () => {
    expect(scheduleActionNotice('created', '2026-12-15T10:30', pick(0))).toContain('Отправка начнётся автоматически')
    expect(scheduleActionNotice('send_now', '2026-12-15T10:30', pick(1))).toContain('The outcome will appear here')
    expect(scheduleActionNotice('cancel', '2026-12-15T10:30', pick(2))).toContain('netiks nosūtīta')
  })

  it('renders the confirmation as a status message', async () => {
    const { ScheduleNotice } = await import('./CreateSchedule')
    const html = renderToStaticMarkup(createElement(ScheduleNotice, { text: 'Готово' }))
    expect(html).toContain('role="status"')
    expect(html).toContain('Готово')
  })
})

describe('waiting for the scheduled mailing worker', () => {
  const now = Date.parse('2026-12-15T10:00:00Z')
  it('keeps checking while the task is due, queued or running', () => {
    expect(awaitingWorker({ status: 'running', dueAt: '2026-12-15T12:00:00Z' }, false, now)).toBe(true)
    expect(awaitingWorker({ status: 'scheduled', dueAt: '2026-12-15T09:59:00Z' }, false, now)).toBe(true)
    expect(awaitingWorker({ status: 'scheduled', dueAt: '2026-12-15T10:05:00Z' }, true, now)).toBe(true)
  })

  it('stops for a future schedule and for every final state', () => {
    expect(awaitingWorker({ status: 'scheduled', dueAt: '2026-12-15T10:05:00Z' }, false, now)).toBe(false)
    for (const status of ['finished', 'cancelled', 'missed', 'needs_attention']) {
      expect(awaitingWorker({ status, dueAt: '2026-12-15T09:00:00Z' }, true, now)).toBe(false)
    }
  })
})
