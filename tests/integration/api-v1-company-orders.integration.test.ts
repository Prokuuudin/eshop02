import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'

// The real key check, API route, site checkout, pricing and order transaction on an in-memory
// PostgreSQL. The route tests replace the key check, so they cannot see what a key order stores.
// Parallel requests are tested in checkout-concurrency-postgres.integration.test.ts.
const { jar } = vi.hoisted(() => ({ jar: { session: undefined as string | undefined } }))

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ unstable_cache: <T,>(fn: T) => fn, revalidateTag: () => undefined, revalidatePath: () => undefined }))
vi.mock('@/lib/mailer', () => ({ sendEmail: async () => undefined }))
vi.mock('@/lib/order-admin-notification-dispatch', () => ({ scheduleImmediateAdminOrderNotification: () => undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'eshop_session' && jar.session ? { value: jar.session } : undefined) }),
}))

const ENV_KEY = 'zq7synthetic-env-key-0001'
const BARE_KEY = 'xw9synthetic-bare-key-0002'
const pickup = { deliveryMethod: 'pickup', pickupStoreId: 'riga-office' }

let pg: PGlite
let socket: PGLiteSocketServer
let db: typeof import('@/lib/prisma').prisma
let createSession: typeof import('@/lib/server-auth').createSession
let apiRoute: typeof import('@/app/api/v1/orders/route').POST
let siteRoute: typeof import('@/app/api/orders/route').POST
let issueKey: typeof import('@/lib/company-api-keys').generateCompanyApiKey

const freePort = (): Promise<number> => new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)) })
})

type ApiAnswer = { status: number; error?: string; data: { orderId: string; total: number; idempotent?: boolean } }
const viaApi = async (key: string, body: object = {}, headers: Record<string, string> = {}): Promise<ApiAnswer> => {
  const response = await apiRoute(new NextRequest('http://localhost/api/v1/orders', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, ...headers },
    body: JSON.stringify({ items: [{ productId: 'shampoo', quantity: 1 }], address: { country: 'LV' }, ...pickup, ...body }),
  }))
  return { status: response.status, ...await response.json() }
}
let requests = 0
const viaSite = async (userId: string, extra: object = {}) => {
  jar.session = await createSession(userId)
  const response = await siteRoute(new NextRequest('http://localhost/api/orders', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++requests % 250}` },
    body: JSON.stringify({ order: {
      firstName: 'Test', lastName: 'Buyer', email: `${userId}@example.test`, phone: '+37120000000', country: 'LV',
      legalDetails: { customerType: 'individual' }, ...pickup, paymentMethod: 'bank', language: 'lv', items: [{ id: 'shampoo', quantity: 1 }], ...extra,
    } }),
  }))
  return { status: response.status, body: await response.json() as { orderId: string; order: { total: number } } }
}
const clearOrders = async () => {
  await db.stockAllocation.deleteMany({})
  await db.orderNotificationOutbox.deleteMany({})
  await db.promoCodeRedemption.deleteMany({})
  await db.order.deleteMany({})
}
const stored = (id: string) => db.order.findUniqueOrThrow({ where: { id } })
const promo = (code: string, limits: object) => db.promoCode.create({ data: { id: code, code, discount: 10, active: true, ...limits } })
/** A 20 EUR order costs 18 with the code and 20 without it. */
const totalOf = ({ status, data, error }: ApiAnswer) => { expect(error).toBeUndefined(); expect(status).toBe(201); return data.total }

beforeAll(async () => {
  const port = await freePort()
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`
  process.env.DATABASE_URL = url
  const dir = mkdtempSync(path.join(tmpdir(), 'api-v1-company-orders-'))
  const file = path.join(dir, 'schema.sql')
  execFileSync(process.execPath, [path.join('node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'diff', '--from-empty', '--to-schema', path.join('prisma', 'schema.prisma'), '--script', '--output', file], { stdio: 'ignore', env: { ...process.env, DATABASE_URL: url } })
  pg = new PGlite()
  await pg.exec(readFileSync(file, 'utf8'))
  rmSync(dir, { recursive: true, force: true })
  socket = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port, maxConnections: 20 })
  await socket.start()

  db = (await import('@/lib/prisma')).prisma
  createSession = (await import('@/lib/server-auth')).createSession
  apiRoute = (await import('@/app/api/v1/orders/route')).POST
  siteRoute = (await import('@/app/api/orders/route')).POST
  issueKey = (await import('@/lib/company-api-keys')).generateCompanyApiKey
  await db.keyValueSetting.create({ data: { key: 'grins-prices-only-maintenance', value: { checkoutClosed: false } } })
  await db.product.create({ data: { id: 'shampoo', title: 'Shampoo', brand: 'Synthetic', category: 'hair', image: '/s.png', price: 20, stock: 1000, isActive: true, isDeleted: false, images: [], badges: [], relatedProductIds: [], oftenBoughtTogether: [], certificates: [], compatibleEquipment: [] } })
  for (const id of ['company-a', 'company-b']) await db.company.create({ data: { id, companyName: id } })
  for (const id of ['anna', 'boris']) {
    await db.user.create({ data: { id, email: `${id}@example.test`, passwordHash: 'x', platformRole: 'customer', companyId: 'company-a', teamRole: 'admin' } })
  }
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await db?.$disconnect(); await socket?.stop(); await pg?.close()
})

beforeEach(async () => {
  vi.stubEnv('V1_API_KEYS', `${ENV_KEY}:company-a,${BARE_KEY}`)
  jar.session = undefined
  await db.rateLimit.deleteMany({})
  await clearOrders()
  await db.promoCode.deleteMany({})
  await db.companyApiKey.deleteMany({})
})

describe('an order placed with an API key', () => {
  it.each([
    ['configured in the environment', async () => ENV_KEY],
    ['issued in the account', async () => (await issueKey('company-a')).plaintext],
  ])('%s belongs to the company and to no account', async (_name, key) => {
    const answer = await viaApi(await key(), { email: '  Buyer@Example.TEST ' })
    expect(answer).toMatchObject({ status: 201, data: { total: 20 } })
    expect(await stored(answer.data.orderId)).toMatchObject({ companyId: 'company-a', userId: null, email: 'buyer@example.test' })
  })

  it('is refused for an unknown key and for another company', async () => {
    expect(await viaApi('unknown-synthetic-key-0009')).toMatchObject({ status: 401 })
    expect(await viaApi(ENV_KEY, {}, { 'x-company-id': 'company-b' })).toMatchObject({ status: 403 })
    expect(await db.order.count()).toBe(0)
  })

  it('earns and spends no bonus points, also after it is paid', async () => {
    const { updateServerOrderPayment } = await import('@/lib/orders-data-store')
    const { data } = await viaApi(ENV_KEY, { email: 'anna@example.test', bonusSpent: 500 })
    await updateServerOrderPayment(data.orderId, { paymentStatus: 'paid' })
    expect(await stored(data.orderId)).toMatchObject({ paymentStatus: 'paid', bonusSpent: null, bonusEarned: null })
    expect(await db.bonusTransaction.count()).toBe(0)
  })

  it('is listed for its own company only', async () => {
    const { GET } = await import('@/app/api/v1/orders/route')
    const { data } = await viaApi(ENV_KEY)
    const list = async (key: string) => (await (await GET(new NextRequest('http://localhost/api/v1/orders', { headers: { 'x-api-key': key } }))).json()).data.orders.map(({ id }: { id: string }) => id)
    expect(await list(ENV_KEY)).toEqual([data.orderId])
    expect(await list((await issueKey('company-b')).plaintext)).toEqual([])
  })

  it('keeps the idempotency keys of two companies apart', async () => {
    const other = (await issueKey('company-b')).plaintext
    const headers = { 'idempotency-key': 'synthetic-repeat-1' }
    const [first, repeated, foreign] = [await viaApi(ENV_KEY, {}, headers), await viaApi(ENV_KEY, {}, headers), await viaApi(other, {}, headers)]
    expect([first.status, repeated.status, foreign.status]).toEqual([201, 200, 201])
    expect(repeated.data).toMatchObject({ orderId: first.data.orderId, idempotent: true })
    expect(foreign.data.orderId).not.toBe(first.data.orderId)
    expect(await stored(foreign.data.orderId)).toMatchObject({ companyId: 'company-b' })
  })

  it('leaves no part of a key anywhere in the database', async () => {
    await promo('ONCE', { perUserLimit: 1 })
    const issued = (await issueKey('company-a')).plaintext
    for (const key of [ENV_KEY, issued, BARE_KEY]) {
      await viaApi(key, { email: 'buyer@example.test', promoCode: 'ONCE' }, { 'x-company-id': 'company-a', 'idempotency-key': `synthetic-${key.length}` })
    }
    const tables = await db.$queryRaw<Array<{ name: string }>>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`
    const rows = await Promise.all(tables.map(({ name }) => db.$queryRawUnsafe<Array<{ row: string }>>(`SELECT to_jsonb(t)::text AS row FROM "${name}" t`)))
    const dump = rows.flat().map(({ row }) => row).join('\n')
    expect(dump).toContain('company-a')
    // The issued key starts with a public prefix; its secret begins after it.
    for (const secret of [ENV_KEY, BARE_KEY]) expect(dump).not.toContain(secret.slice(0, 8))
    expect(dump).not.toContain(issued.slice(0, 'b2b_live_'.length + 3))
  })
})

describe('a promo code limited per customer, used with an API key', () => {
  it('is counted for the company: another e-mail or another key does not give it again', async () => {
    await promo('ONCE', { perUserLimit: 1 })
    const first = (await issueKey('company-a')).plaintext
    expect(totalOf(await viaApi(first, { promoCode: 'ONCE', email: 'one@example.test' }))).toBe(18)
    expect(totalOf(await viaApi(first, { promoCode: 'ONCE', email: 'two@example.test' }))).toBe(20)
    const reissued = (await issueKey('company-a')).plaintext
    expect(totalOf(await viaApi(reissued, { promoCode: 'once', email: 'three@example.test' }))).toBe(20)
    expect(totalOf(await viaApi(ENV_KEY, { promoCode: 'ONCE', email: 'four@example.test' }))).toBe(20)
    expect(await db.promoCode.findUniqueOrThrow({ where: { code: 'ONCE' } })).toMatchObject({ usedCount: 1 })
  })

  it('is counted for each company on its own, also for the same e-mail', async () => {
    await promo('TWICE', { perUserLimit: 2 })
    const other = (await issueKey('company-b')).plaintext
    const totals: number[] = []
    for (const key of [ENV_KEY, ENV_KEY, ENV_KEY, other, other, other]) totals.push(totalOf(await viaApi(key, { promoCode: 'TWICE', email: 'same@example.test' })))
    expect(totals).toEqual([18, 18, 20, 18, 18, 20])
  })

  it('counts what the company used on the site', async () => {
    await promo('ONCE', { perUserLimit: 1 })
    expect((await viaSite('anna', { promoCode: 'ONCE' })).body.order.total).toBe(18)
    expect(totalOf(await viaApi(ENV_KEY, { promoCode: 'ONCE', email: 'new@example.test' }))).toBe(20)
    expect(totalOf(await viaApi((await issueKey('company-b')).plaintext, { promoCode: 'ONCE', email: 'new@example.test' }))).toBe(18)
  })

  it('"first order only" means the first order of the company, placed anywhere and with or without a code', async () => {
    await promo('FIRST', { firstOrderOnly: true })
    expect(totalOf(await viaApi(ENV_KEY, { promoCode: 'FIRST', email: 'one@example.test' }))).toBe(18)
    expect(totalOf(await viaApi(ENV_KEY, { promoCode: 'FIRST', email: 'two@example.test' }))).toBe(20)
    await clearOrders()
    await viaSite('anna')
    expect(totalOf(await viaApi(ENV_KEY, { promoCode: 'FIRST', email: 'three@example.test' }))).toBe(20)
    expect(totalOf(await viaApi((await issueKey('company-b')).plaintext, { promoCode: 'FIRST', email: 'one@example.test' }))).toBe(18)
  })

  it.each([['perUserLimit', { perUserLimit: 5 }], ['firstOrderOnly', { firstOrderOnly: true }]])('is not applied without an e-mail or a key bound to a company (%s)', async (_name, limits) => {
    await promo('LIMITED', limits)
    for (const email of [undefined, '', '   ', 42]) expect(totalOf(await viaApi(ENV_KEY, { promoCode: 'LIMITED', email }))).toBe(20)
    await clearOrders()
    for (const company of ['company-a', 'company-b', 'made-up']) {
      expect(totalOf(await viaApi(BARE_KEY, { promoCode: 'LIMITED', email: 'buyer@example.test' }, { 'x-company-id': company }))).toBe(20)
    }
    expect(await db.promoCode.findUniqueOrThrow({ where: { code: 'LIMITED' } })).toMatchObject({ usedCount: 0 })
  })

  it('does not affect a code without personal limits', async () => {
    await promo('OPEN', {})
    expect(totalOf(await viaApi(ENV_KEY, { promoCode: 'OPEN' }))).toBe(18)
    expect(totalOf(await viaApi(BARE_KEY, { promoCode: 'OPEN' }, { 'x-company-id': 'company-b' }))).toBe(18)
  })
})

describe('the site checkout', () => {
  it('still counts personal limits per account, whatever the company did with its key', async () => {
    await promo('ONCE', { perUserLimit: 1 })
    expect(totalOf(await viaApi(ENV_KEY, { promoCode: 'ONCE', email: 'anna@example.test' }))).toBe(18)
    const totals: number[] = []
    for (const buyer of ['anna', 'anna', 'boris']) totals.push((await viaSite(buyer, { promoCode: 'ONCE' })).body.order.total)
    expect(totals).toEqual([18, 20, 18])
  })

  it('still counts the first order per account', async () => {
    await promo('FIRST', { firstOrderOnly: true })
    await viaApi(ENV_KEY, { email: 'anna@example.test' })
    const totals: number[] = []
    for (const buyer of ['anna', 'anna', 'boris']) totals.push((await viaSite(buyer, { promoCode: 'FIRST' })).body.order.total)
    expect(totals).toEqual([18, 20, 18])
  })

  it('still stores the account and its company, and refuses an account that is gone', async () => {
    const { createServerOrder } = await import('@/lib/orders-data-store')
    const { AccountOwnerMissingError } = await import('@/lib/account-owner-lock')
    const { body } = await viaSite('anna')
    const order = await stored(body.orderId)
    expect(order).toMatchObject({ userId: 'anna', companyId: 'company-a' })
    await expect(createServerOrder({ ...body.order, userId: 'merged-away' } as never)).rejects.toBeInstanceOf(AccountOwnerMissingError)
  })
})
