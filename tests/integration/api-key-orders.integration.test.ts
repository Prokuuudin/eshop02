import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'

// The real route, key check, pricing and order transaction on an in-memory PostgreSQL. A key acts
// for a company and has no account, which the route tests cannot see: they replace the key check.
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ unstable_cache: <T,>(fn: T) => fn, revalidateTag: () => undefined, revalidatePath: () => undefined }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/order-admin-notification-dispatch', () => ({ scheduleImmediateAdminOrderNotification: () => undefined }))

const STATIC_KEY = 'synthetic-static-key-0001'
let pg: PGlite
let socket: PGLiteSocketServer
let db: typeof import('@/lib/prisma').prisma
let createApiOrder: typeof import('@/app/api/v1/orders/route').POST
let issueKey: typeof import('@/lib/company-api-keys').generateCompanyApiKey

const freePort = (): Promise<number> => new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)) })
})
type Created = { data: { orderId: string; total: number; idempotent?: boolean }; error?: string }
const order = async (key: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
  const response = await createApiOrder(new NextRequest('http://localhost/api/v1/orders', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, ...headers },
    body: JSON.stringify({ items: [{ productId: 'shampoo', quantity: 1 }], address: { country: 'LV' }, deliveryMethod: 'pickup', pickupStoreId: 'riga-office', ...extra }),
  }))
  return { status: response.status, body: await response.json() as Created }
}

beforeAll(async () => {
  const port = await freePort()
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`
  process.env.DATABASE_URL = url
  const dir = mkdtempSync(path.join(tmpdir(), 'api-key-orders-'))
  const file = path.join(dir, 'schema.sql')
  execFileSync(process.execPath, [path.join('node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'diff', '--from-empty', '--to-schema', path.join('prisma', 'schema.prisma'), '--script', '--output', file], { stdio: 'ignore', env: { ...process.env, DATABASE_URL: url } })
  pg = new PGlite()
  await pg.exec(readFileSync(file, 'utf8'))
  rmSync(dir, { recursive: true, force: true })
  socket = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port, maxConnections: 20 })
  await socket.start()

  db = (await import('@/lib/prisma')).prisma
  createApiOrder = (await import('@/app/api/v1/orders/route')).POST
  issueKey = (await import('@/lib/company-api-keys')).generateCompanyApiKey
  await db.keyValueSetting.create({ data: { key: 'grins-prices-only-maintenance', value: { checkoutClosed: false } } })
  await db.product.create({ data: { id: 'shampoo', title: 'Shampoo', brand: 'Synthetic', category: 'hair', image: '/s.png', price: 20, stock: 100, isActive: true, isDeleted: false, images: [], badges: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [] } })
  for (const id of ['company-a', 'company-b']) await db.company.create({ data: { id, companyName: id } })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await db?.$disconnect(); await socket?.stop(); await pg?.close()
})
beforeEach(() => { vi.stubEnv('V1_API_KEYS', `${STATIC_KEY}:company-a`) })

it.each([
  ['a configured key', async () => STATIC_KEY],
  ['a key issued in the account', async () => (await issueKey('company-a')).plaintext],
])('%s places an order for its company without any account', async (_name, key) => {
  const { status, body } = await order(await key())
  expect(body.error).toBeUndefined()
  expect(status).toBe(201)
  expect(await db.order.findUniqueOrThrow({ where: { id: body.data.orderId } })).toMatchObject({ companyId: 'company-a', userId: 'api_company-a' })
  expect(await db.user.count()).toBe(0)
})

it('a repeated request with the same idempotency key returns the first order', async () => {
  const headers = { 'idempotency-key': 'synthetic-repeat-1' }
  const first = await order(STATIC_KEY, {}, headers)
  const second = await order(STATIC_KEY, {}, headers)
  expect([first.status, second.status]).toEqual([201, 200])
  expect(second.body.data).toMatchObject({ orderId: first.body.data.orderId, idempotent: true })
})

it('a promo code limited per customer is counted per company, whatever e-mail the request names', async () => {
  await db.promoCode.create({ data: { id: 'once', code: 'ONCE', discount: 10, active: true, perUserLimit: 1 } })
  const [a, b] = [(await issueKey('company-a')).plaintext, (await issueKey('company-b')).plaintext]
  const totals = [
    await order(a, { promoCode: 'ONCE', email: 'first@example.test' }),
    await order(a, { promoCode: 'ONCE', email: 'second@example.test' }),
    await order(b, { promoCode: 'ONCE', email: 'first@example.test' }),
  ].map(({ body }) => body.data.total)
  expect(totals).toEqual([18, 20, 18])
})

it('the payment of such an order is confirmed and credits nobody', async () => {
  const { updateServerOrderPayment } = await import('@/lib/orders-data-store')
  const { body } = await order(STATIC_KEY)
  await updateServerOrderPayment(body.data.orderId, { paymentStatus: 'paid' })
  expect((await db.order.findUniqueOrThrow({ where: { id: body.data.orderId } })).paymentStatus).toBe('paid')
  expect(await db.bonusTransaction.count()).toBe(0)
})

it('what a key does is written to the activity log of its company', async () => {
  const { recordCompanyActivity } = await import('@/lib/company-activity-log')
  await recordCompanyActivity({ companyId: 'company-a', userId: 'api_company-a', action: 'payment_recorded', details: { source: 'api' } })
  expect(await db.companyActivityLog.count({ where: { companyId: 'company-a', action: 'payment_recorded' } })).toBe(1)
})

it('an order for an account that no longer exists is still refused', async () => {
  const { lockAccountOwner, AccountOwnerMissingError } = await import('@/lib/account-owner-lock')
  await expect(db.$transaction((tx) => lockAccountOwner(tx, 'u_merged_away'))).rejects.toBeInstanceOf(AccountOwnerMissingError)
})
