import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'

function releaseSha(): string | undefined {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 1_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return /^[0-9a-f]{40}$/u.test(sha) ? sha : undefined
  } catch {
    return undefined
  }
}

async function main(): Promise<void> {
  if (process.argv.length > 2) throw new Error('unexpected_arguments')
  const passId = randomUUID()
  const started = Date.now()
  if (process.env.MAILINGS_SCHEDULING_ENABLED !== 'true') {
    console.log(JSON.stringify({ event: 'scheduled_mailings_pass', passId, result: 'disabled' }))
    return
  }
  const { runScheduledMailings, SCHEDULED_MAILING_BUDGET } = await import('@/lib/mailings/scheduled-worker')
  const { prisma } = await import('@/lib/prisma')
  const timer = setTimeout(() => {
    console.error(JSON.stringify({ event: 'scheduled_mailings_timeout', passId }))
    process.exit(1)
  }, SCHEDULED_MAILING_BUDGET.hardMs)
  try {
    const result = await runScheduledMailings()
    console.log(JSON.stringify({
      event: 'scheduled_mailings_pass', passId, durationMs: Date.now() - started,
      release: releaseSha(),
      ...result,
    }))
  } finally {
    try { await prisma.$disconnect() } finally { clearTimeout(timer) }
  }
}

main().catch(() => {
  console.error(JSON.stringify({ event: 'scheduled_mailings_pass_failed' }))
  process.exitCode = 1
})
