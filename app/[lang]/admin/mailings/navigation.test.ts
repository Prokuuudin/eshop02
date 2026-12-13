import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getAdminDashboardCards } from '../admin-dashboard-cards'
import { getKnowledgeArticles } from '../help/knowledge/knowledge-articles'
import { getOnboardingSteps } from '../help/onboarding/onboarding-steps'
import { hasAdminPermission, permissionForAdminPath } from '@/lib/admin-permissions'

const ROOT = process.cwd()
// A string literal starting with the old address (comments and the API path don't count).
const OLD_PAGE = /['"`]\/admin\/notifications\/send/
// Files allowed to name the old address: the redirect itself and the breadcrumb route list.
const ALLOWED = new Set([
  'app/[lang]/admin/notifications/send/page.tsx',
  'lib/breadcrumb-routes.ts',
])

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

describe('mailings navigation (stage 2b)', () => {
  it('no page, menu, card or help text links to the former notification page', () => {
    const offenders = ['app', 'components', 'lib']
      .flatMap((dir) => sourceFiles(join(ROOT, dir)))
      .map((path) => relative(ROOT, path).split(sep).join('/'))
      .filter((path) => !ALLOWED.has(path))
      .filter((path) => OLD_PAGE.test(readFileSync(join(ROOT, path), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('the deleted segment broadcast form is not referenced', () => {
    const offenders = ['app', 'components', 'lib']
      .flatMap((dir) => sourceFiles(join(ROOT, dir)))
      .filter((path) => readFileSync(path, 'utf8').includes('SegmentBroadcastPanel'))
    expect(offenders).toEqual([])
  })

  it('the admin menu lists the centre under Marketing, not under Customers', () => {
    const nav = readFileSync(join(ROOT, 'components/admin/AdminHeaderNav.tsx'), 'utf8')
    expect(nav).toContain("{ title: 'marketing.mailings', href: '/admin/mailings' }")
    expect(nav).not.toContain('customers.notifications')
    for (const label of ["'marketing.mailings': 'Рассылки'", "'marketing.mailings': 'Mailings'", "'marketing.mailings': 'Izsūtnes'"]) {
      expect(nav).toContain(label)
    }
  })

  it('the menu item follows the centre permission: admin yes, manager no', () => {
    expect(permissionForAdminPath('/admin/mailings')).toBe('marketing.manage')
    expect(permissionForAdminPath('/admin/mailings/guide')).toBe('marketing.manage')
    expect(permissionForAdminPath('/admin/notifications/send')).toBe('marketing.manage')
    expect(hasAdminPermission({ platformRole: 'admin' }, permissionForAdminPath('/admin/mailings'))).toBe(true)
    expect(hasAdminPermission({ platformRole: 'customer', teamRole: 'manager' }, permissionForAdminPath('/admin/mailings'))).toBe(false)
  })

  it('the dashboard card and help point to the centre in every language', () => {
    const l = (ru: string): string => ru
    const cards = getAdminDashboardCards({ t: (key) => key, l, tl: (_key, ru) => ru })
    expect(cards.filter((card) => card.href === '/admin/mailings')).toHaveLength(1)
    for (const language of ['ru', 'en', 'lv'] as const) {
      expect(getKnowledgeArticles(language).some((article) => article.href === '/admin/mailings/guide')).toBe(true)
      expect(getOnboardingSteps(language).some((step) => step.href === '/admin/mailings/guide#marketing')).toBe(true)
    }
    expect(getKnowledgeArticles('lv').find((article) => article.href === '/admin/mailings/guide')?.title).toBe('Izsūtnes')
    expect(getKnowledgeArticles('en').find((article) => article.href === '/admin/mailings/guide')?.title).toBe('Mailings')
  })
})
