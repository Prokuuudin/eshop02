// Build a release artifact off the Plesk host in a disposable Docker container.
// Usage: node scripts/plesk/build-worker.mjs <FULL_SHA> <PRIVATE_BUILD_ENV> <OUTPUT_DIR>
// The build env file stays outside the repository; see docs/deploy-plesk.md.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const IMAGE = 'hairshop-release-worker:24.24.0'
const NPM_CACHE_VOLUME = 'hairshop-release-npm-cache'

const [sha, buildEnv, outputDir] = process.argv.slice(2)
if (!/^[a-f0-9]{40}$/.test(sha ?? '') || !buildEnv || !outputDir) {
  console.error('usage: node scripts/plesk/build-worker.mjs <FULL_SHA> <PRIVATE_BUILD_ENV> <OUTPUT_DIR>')
  process.exit(2)
}

function run(args, options = {}) {
  const result = spawnSync('docker', args, { stdio: 'inherit', ...options })
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed (${result.signal ?? result.status ?? result.error?.code})`)
  return result
}

const here = path.dirname(fileURLToPath(import.meta.url))
const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: here, encoding: 'utf8' })
if (git.status !== 0) throw new Error('Run from a Git checkout of the repository')
const gitDir = git.stdout.trim()
const envFile = fs.realpathSync(buildEnv)
const repoRoot = fs.realpathSync(path.dirname(gitDir))
if (envFile.startsWith(repoRoot + path.sep)) throw new Error('Keep the build env file outside the repository')
fs.mkdirSync(outputDir, { recursive: true })
const out = fs.realpathSync(outputDir)

run(['build', '--quiet', '--tag', IMAGE, path.join(here, 'worker')], { stdio: ['ignore', 'ignore', 'inherit'] })
const extra = []
// Rehearsals point the worker at an isolated database container; production uses Neon.
if (process.env.HAIRSHOP_WORKER_NETWORK) extra.push('--network', process.env.HAIRSHOP_WORKER_NETWORK)
for (const name of ['HAIRSHOP_BUILD_TIMEOUT', 'HAIRSHOP_BUILD_WORKERS']) {
  if (process.env[name]) extra.push('--env', name)
}
run([
  'run', '--rm', '--init', ...extra,
  '--volume', `${gitDir}:/source.git:ro`,
  '--volume', `${envFile}:/input/build.env:ro`,
  '--volume', `${out}:/out`,
  '--volume', `${NPM_CACHE_VOLUME}:/home/builder/.npm`,
  IMAGE, sha,
])
