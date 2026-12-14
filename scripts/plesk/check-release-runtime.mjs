import path from 'node:path'
import { createRequire } from 'node:module'

const dir = process.argv[2]
const load = createRequire(path.join(dir, 'package.json'))
const next = load('next')
const sharp = load('sharp')
const { Prisma, PrismaClient } = load('./generated/prisma/client.ts')
const { PrismaPg } = load('@prisma/adapter-pg')
const { PrismaNeon } = load('@prisma/adapter-neon')

if (typeof next !== 'function' || Prisma.prismaVersion.client !== load('@prisma/client/package.json').version) {
  throw new Error('Next.js or generated Prisma Client does not match the runtime')
}
// Instantiate both adapters without connecting to a database.
const options = { connectionString: 'postgresql://unused@127.0.0.1:1/unused' }
for (const Adapter of [PrismaPg, PrismaNeon]) {
  const client = new PrismaClient({ adapter: new Adapter(options) })
  await client.$disconnect()
}
const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).png().toBuffer()
const { width, height, format } = await sharp(png).metadata()
if (width !== 1 || height !== 1 || format !== 'png') throw new Error('Native sharp PNG probe failed')
console.log('Artifact runtime: Next.js, Prisma adapters and sharp OK')
