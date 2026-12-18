import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PENDING_CARD_REQUESTS_URL } from '@/lib/admin/card-requests'

const { findMany, count } = vi.hoisted(() => ({ findMany: vi.fn(), count: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { accessRequest: { findMany, count } } }))
vi.mock('@/lib/server-auth', () => ({ getServerUser: async () => ({ id: 'admin-1', platformRole: 'admin' }) }))

import { GET } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  findMany.mockResolvedValue([])
  count.mockResolvedValue(0)
})

describe('GET /api/admin/access-requests', () => {
  it('lists and counts the same pending no-card applications for both dashboards', async () => {
    await GET(new NextRequest(`http://localhost${PENDING_CARD_REQUESTS_URL}`))
    const where = { status: 'pending', requestType: 'no-card' }
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where }))
    expect(count).toHaveBeenCalledWith({ where })
  })

  it('does not filter when nothing is asked', async () => {
    await GET(new NextRequest('http://localhost/api/admin/access-requests'))
    expect(count).toHaveBeenCalledWith({ where: {} })
  })
})
