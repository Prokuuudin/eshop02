import { prisma } from '../../lib/prisma'

async function check() {
  try {
    const [session] = await prisma.$queryRaw<{ transaction_read_only: string }[]>`SHOW transaction_read_only`
    if (session?.transaction_read_only !== 'on') throw new Error('Read-only session required')
  } finally {
    await prisma.$disconnect()
  }
}

check().catch(() => {
  console.error('Cannot verify a read-only build database session')
  process.exitCode = 1
})
