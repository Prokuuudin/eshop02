import { describe, expect, it } from 'vitest'
import type { User } from '@/lib/auth-types'
import { buildAccountProfileUser } from './account-profile-user'

const user = (cardNumber: string, companyId?: string): User => ({
  id: 'test-user',
  email: 'customer@example.test',
  password: 'not-used',
  cardNumber,
  companyId,
})

describe('account profile card number', () => {
  it('keeps the individual customer card when there is no company', () => {
    expect(buildAccountProfileUser(user('100001'), null).cardNumber).toBe('100001')
  })

  it('shows the company card for a company customer', () => {
    expect(buildAccountProfileUser(user('100001', 'company-1'), { cardNumber: '200002' }).cardNumber)
      .toBe('200002')
  })
})
