import type { User } from '@/lib/auth-types'
import type { CompanyProfile } from '@/lib/company-store'

export const buildAccountProfileUser = <T extends User>(
  user: T,
  company: Pick<CompanyProfile, 'cardNumber'> | null | undefined,
): T => ({
  ...user,
  cardNumber: company?.cardNumber ?? user.cardNumber,
})
