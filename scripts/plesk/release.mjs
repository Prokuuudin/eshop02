import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseEnv } from 'node:util'
import { artifactRuntime, packArtifact, unpackArtifact } from './release-artifact.mjs'
import layoutModule from './release-layout.cjs'

const { layout, release, activeRelease } = layoutModule
const [app, command, ...args] = process.argv.slice(2)
process.umask(0o077)

function run(file, args, options) {
  const result = spawnSync(file, args, { stdio: 'inherit', ...options })
  if (result.status !== 0) throw new Error(`${file} failed (${result.signal ?? result.status ?? result.error?.code})`)
}

function atomicFile(destination, text) {
  const temporary = `${destination}.${randomUUID()}`
  fs.writeFileSync(temporary, text, { flag: 'wx' })
  fs.renameSync(temporary, destination)
}

function switchTo(paths, next) {
  const temporary = path.join(paths.home, `.current-${randomUUID()}`)
  fs.symlinkSync(next.dir, temporary)
  fs.renameSync(temporary, paths.current)
}

function hash(data) {
  return createHash('sha256').update(data).digest('hex')
}

function staticInventory(source) {
  const inventory = Object.create(null)
  for (const entry of fs.readdirSync(source, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    if (!entry.isFile()) throw new Error('Unexpected non-regular file in Next.js static output')
    const file = path.join(entry.parentPath, entry.name)
    const relative = path.relative(source, file)
    const bytes = fs.readFileSync(file)
    const digest = hash(bytes)
    inventory[relative] = digest
  }
  return inventory
}

function publishStatic(source, assets, inventory = staticInventory(source)) {
  for (const [relative, digest] of Object.entries(inventory)) {
    const target = path.join(assets, relative)
    if (fs.existsSync(target)) {
      if (hash(fs.readFileSync(target)) !== digest) throw new Error(`Static content collision: ${relative}`)
    }
  }
  for (const relative of Object.keys(inventory)) {
    const target = path.join(assets, relative)
    if (!fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      atomicFile(target, fs.readFileSync(path.join(source, relative)))
    }
  }
  return inventory
}

function importLegacyStatic(paths) {
  const source = path.join(paths.app, '.next', 'static')
  if (fs.realpathSync(source) !== source) throw new Error('Legacy static must be a physical directory')
  fs.mkdirSync(paths.assets, { recursive: true })
  const inventory = publishStatic(source, paths.assets)
  atomicFile(path.join(paths.home, 'legacy-static.json'), JSON.stringify(inventory))
  console.log(`IMPORTED ${Object.keys(inventory).length} legacy static files`)
}

// Each Next.js prerender worker holds its own pool on the production database.
// Two workers match the former on-host build of the 3 vCPU subscription.
function buildWorkers() {
  const value = process.env.HAIRSHOP_BUILD_WORKERS ?? '2'
  if (!/^[1-4]$/.test(value)) throw new Error('HAIRSHOP_BUILD_WORKERS must be 1-4')
  return value
}

function buildIn(dir, source, sha, buildFile, id) {
  const credentials = fs.lstatSync(buildFile)
  if (!credentials.isFile() || (credentials.mode & 0o077) || credentials.uid !== process.getuid()) {
    throw new Error('Build environment file must be private and owned by this user')
  }
  const supplied = parseEnv(fs.readFileSync(buildFile, 'utf8'))
  const database = new URL(supplied.DATABASE_URL)
  if (!['postgres:', 'postgresql:'].includes(database.protocol) ||
      database.hostname.includes('-pooler.') ||
      !database.searchParams.get('options')?.split(/\s+/).includes('default_transaction_read_only=on')) {
    throw new Error('Use a direct build DATABASE_URL with default_transaction_read_only=on')
  }
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: process.env.LANG ?? 'C.UTF-8',
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_DEPLOYMENT_ID: id,
    HAIRSHOP_RELEASE_BUILD_ID: id,
    HAIRSHOP_BUILD_WORKERS: buildWorkers(),
    DATABASE_URL: supplied.DATABASE_URL,
  }
  for (const [key, value] of Object.entries(supplied)) {
    if (key.startsWith('NEXT_PUBLIC_')) env[key] = value
  }

  const archive = path.join(dir, '.source.tar')
  run('git', ['-C', source, 'archive', '--output', archive, sha])
  run('tar', ['-xf', archive, '-C', dir])
  fs.unlinkSync(archive)
  const options = { cwd: dir, env }
  run('nice', ['-n', '10', 'npm', 'ci', '--include=dev'], options)
  run('nice', ['-n', '10', 'npx', '--no-install', 'prisma', 'generate'], options)
  const preflight = path.join(dir, 'scripts', 'plesk', 'check-build-db.ts')
  run(process.execPath, ['--conditions=react-server', '--import', 'tsx', preflight], options)
  run('nice', ['-n', '10', 'npm', 'run', 'build:plesk'], options)
}

// An artifact leaves the build host, so its Next.js output must not carry the build credential.
function assertNoBuildCredential(dir, buildFile) {
  const { DATABASE_URL } = parseEnv(fs.readFileSync(buildFile, 'utf8'))
  const { password } = new URL(DATABASE_URL)
  const secrets = [DATABASE_URL, password, decodeURIComponent(password)]
    .filter(value => value.length >= 8)
    .map(value => Buffer.from(value))
  const output = path.join(dir, '.next')
  for (const entry of fs.readdirSync(output, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    const relative = path.relative(output, file)
    if (relative === 'cache' || relative.startsWith('cache' + path.sep)) continue
    const bytes = fs.readFileSync(file)
    if (secrets.some(secret => bytes.includes(secret))) {
      throw new Error(`Build output contains the build database credential: .next/${relative}`)
    }
  }
}

function inventoryFor(dir) {
  const inventory = staticInventory(path.join(dir, '.next', 'static'))
  if (!['.js', '.css'].every(ext => Object.keys(inventory).some(file => file.endsWith(ext)))) {
    throw new Error('Expected both JS and CSS in build output')
  }
  return inventory
}

function seal(paths, dir, { id, sha, inventory }) {
  const staticDir = path.join(dir, '.next', 'static')
  publishStatic(staticDir, paths.assets, inventory)
  // The shared store now owns a copy of the published bytes.
  fs.renameSync(staticDir, path.join(dir, '.static-published'))
  fs.symlinkSync(paths.assets, staticDir)
  fs.rmSync(path.join(dir, '.static-published'), { recursive: true })
  fs.symlinkSync(path.join(paths.app, '.env.local'), path.join(dir, '.env.local'))
  atomicFile(path.join(dir, '.release.json'), JSON.stringify({ id, sha, inventory }))
  const finalDir = path.join(paths.releases, id)
  if (dir !== finalDir) fs.renameSync(dir, finalDir)
  console.log(`READY ${id}`)
}

function prepareReleases(paths) {
  fs.mkdirSync(paths.releases, { recursive: true })
  fs.mkdirSync(paths.assets, { recursive: true })
  if (fs.readdirSync(paths.releases).length >= 3) {
    throw new Error('Review release retention before preparing another release')
  }
}

async function build(paths, source, sha, buildFile, archive) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Build needs a full commit SHA')
  const id = `${sha}-${Date.now()}-${randomUUID().slice(0, 8)}`
  if (archive) artifactRuntime()
  else prepareReleases(paths)
  const dir = archive ? fs.mkdtempSync(path.join(paths.home, '.build-')) : path.join(paths.releases, id)
  if (!archive) fs.mkdirSync(dir)
  try {
    buildIn(dir, source, sha, buildFile, id)
    const manifest = { id, sha, inventory: inventoryFor(dir) }
    if (archive) {
      assertNoBuildCredential(dir, buildFile)
      await packArtifact(dir, archive, manifest)
    }
    else seal(paths, dir, manifest)
  } finally {
    if (archive) fs.rmSync(dir, { recursive: true, force: true })
  }
}

async function importArtifact(paths, archive, sha, digest) {
  prepareReleases(paths)
  const dir = fs.mkdtempSync(path.join(paths.releases, '.incoming-'))
  try {
    const manifest = await unpackArtifact(dir, archive, sha, digest)
    if (fs.existsSync(path.join(paths.releases, manifest.id))) throw new Error('Release ID already exists')
    const inventory = inventoryFor(dir)
    if (Object.keys(inventory).length !== Object.keys(manifest.inventory).length ||
        Object.entries(inventory).some(([file, value]) => manifest.inventory[file] !== value)) {
      throw new Error('Static checksums do not match the artifact manifest')
    }
    seal(paths, dir, { ...manifest, inventory })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

async function restart(paths) {
  const previous = fs.statSync(paths.restart, { throwIfNoEntry: false })
  // Passenger compares restart timestamps at second-level precision.
  const wait = previous ? Math.floor(previous.mtimeMs / 1000) * 1000 + 1001 - Date.now() : 0
  if (wait > 2000) throw new Error('Restart marker timestamp is in the future')
  if (wait > 0) await sleep(wait)
  fs.closeSync(fs.openSync(paths.restart, 'a'))
  const now = new Date()
  fs.utimesSync(paths.restart, now, now)
}

function assetSamples(manifest, other) {
  return ['.js', '.css'].map(ext => {
    const files = Object.keys(manifest.inventory).filter(name => name.endsWith(ext))
    const chunks = files.filter(name => name.startsWith('chunks/'))
    const candidates = chunks.length ? chunks : files
    const file = candidates.find(name => !other.inventory[name]) ?? candidates[0]
    if (!file) throw new Error(`Release has no ${ext} health sample`)
    return [file, manifest.inventory[file], ext]
  })
}

async function verify(site, target, previous, deadlineMs) {
  const samples = [...assetSamples(target, previous), ...assetSamples(previous, target)]
  const end = performance.now() + deadlineMs
  let successful = 0
  let lastError
  while (performance.now() < end) {
    const options = {
      signal: AbortSignal.timeout(Math.max(1, Math.min(5000, Math.ceil(end - performance.now())))),
      redirect: 'error',
      headers: { 'cache-control': 'no-cache', 'accept-encoding': 'identity' },
    }
    try {
      const healthUrl = new URL('/api/health', site)
      healthUrl.searchParams.set('_deploy', randomUUID())
      const response = await fetch(healthUrl, options)
      if (response.status !== 200 || response.headers.get('x-release-id') !== target.id ||
          response.headers.get('x-release-sha') !== target.sha) {
        await response.body?.cancel()
        throw new Error('Health did not match the target release')
      }
      const health = await response.json()
      if (health.status !== 'ok' || health.db !== 'ok') throw new Error('Database health is degraded')
      const storefront = await fetch(new URL('/lv', site), options)
      const html = await storefront.text()
      if (storefront.status !== 200 || !html.includes('/_next/static/') ||
          !html.includes(`data-dpl-id="${target.id}"`)) {
        throw new Error('Storefront probe failed')
      }
      for (const [file, digest, ext] of samples) {
        const url = new URL('/_next/static/' + file.split('/').map(encodeURIComponent).join('/'), site)
        const asset = await fetch(url, options)
        const body = Buffer.from(await asset.arrayBuffer())
        const mime = asset.headers.get('content-type')?.split(';')[0]
        const validMime = ext === '.css' ? mime === 'text/css' : ['text/javascript', 'application/javascript'].includes(mime)
        if (asset.status !== 200 || !validMime || hash(body) !== digest) {
          throw new Error(`Static probe failed: ${file}`)
        }
      }
      if (++successful === 3) return
    } catch (error) {
      successful = 0
      lastError = error
    }
    await sleep(Math.max(0, Math.min(500, end - performance.now())))
  }
  throw new Error(`Release verification timed out: ${lastError?.message ?? 'too few successful samples'}`)
}

function siteUrl(site) {
  const url = new URL(site)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
    throw new Error('Use public HTTPS or an isolated loopback rehearsal')
  }
  return url
}

function deadline(seconds) {
  const deadlineMs = Number(seconds ?? '45') * 1000
  if (!Number.isInteger(deadlineMs) || deadlineMs < 2000 || deadlineMs > 120000) {
    throw new Error('Health deadline must be between 2 and 120 seconds')
  }
  return deadlineMs
}

function journal(paths) {
  return fs.existsSync(paths.pending) ? JSON.parse(fs.readFileSync(paths.pending, 'utf8')) : null
}

// Read-only verification of the serving release. During the first cutover the
// static files imported from the legacy checkout serve as the second version.
async function check(paths, site, seconds) {
  const target = activeRelease(paths)
  const legacy = path.join(paths.home, 'legacy-static.json')
  const other = journal(paths)?.firstCutover && fs.existsSync(legacy)
    ? { inventory: JSON.parse(fs.readFileSync(legacy, 'utf8')) }
    : target
  await verify(siteUrl(site), target, other, deadline(seconds))
  console.log(`VERIFIED ${target.id}`)
}

async function activate(paths, command, site, requested, healthSeconds) {
  const url = siteUrl(site)
  const deadlineMs = deadline(command === 'recover' ? requested : healthSeconds)
  const pending = journal(paths)
  if (pending?.firstCutover) throw new Error('Finish or revert the first cutover first')
  if (command === 'recover') {
    if (!pending) throw new Error('No interrupted release to recover')
    const previous = release(paths, pending.previous)
    const next = release(paths, pending.next)
    const current = activeRelease(paths)
    if (current.id !== previous.id && current.id !== next.id) throw new Error('Current disagrees with recovery journal')
    // An interrupted activation returns to the release it replaced; an
    // interrupted rollback continues to its target, never to the broken release.
    await restore(paths, url, pending.mode === 'rollback' ? next : previous, deadlineMs)
    return
  }
  // An operator rollback is the way out of a failed transition, so it may
  // replace an unfinished journal; activation may not.
  if (pending && command !== 'rollback') throw new Error('Recover the pending release first')

  const previous = activeRelease(paths)
  const next = release(paths, requested)
  if (previous.id === next.id) {
    // Lets the operator keep the release an interrupted transition stopped on.
    if (command !== 'rollback' || !pending) throw new Error('Target is already active')
    await verify(url, next, next, deadlineMs)
    fs.unlinkSync(paths.pending)
    console.log(`CONFIRMED ${next.id}`)
    return
  }
  // A rollback must not depend on the health or static files of the release it
  // replaces, but returns to it on failure only if it was healthy.
  const previousHealthy = command === 'rollback'
    ? await verify(url, previous, previous, Math.min(deadlineMs, 10000)).then(() => true, () => false)
    : await verify(url, previous, previous, deadlineMs).then(() => true)
  atomicFile(paths.pending, JSON.stringify({ previous: previous.id, next: next.id, mode: command }))
  const start = performance.now()
  try {
    switchTo(paths, next)
    await restart(paths)
    await verify(url, next, command === 'rollback' ? next : previous, deadlineMs)
    fs.unlinkSync(paths.pending)
    console.log(`ACTIVE ${next.id} ${Math.round(performance.now() - start)}ms`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
    if (!previousHealthy) {
      // Returning to a release that already failed would not help: jobs stay
      // deferred until recover or another rollback succeeds.
      console.error(`Rollback target not verified; current is ${activeRelease(paths).id}`)
      return
    }
    // From here recover must return to the healthy release, not retry the target.
    if (command === 'rollback') atomicFile(paths.pending, JSON.stringify({ previous: previous.id, next: next.id, mode: 'activate' }))
    await restore(paths, url, previous, deadlineMs)
  }
}

async function restore(paths, url, target, deadlineMs) {
  const start = performance.now()
  switchTo(paths, target)
  await restart(paths)
  // Only the restored release's own static files are required, so a broken
  // candidate cannot keep jobs paused after it is gone.
  await verify(url, target, target, deadlineMs)
  fs.unlinkSync(paths.pending)
  console.log(`ROLLED BACK ${target.id} ${Math.round(performance.now() - start)}ms`)
}

try {
  const paths = layout(app)
  if (command === 'cwd') console.log(activeRelease(paths).dir)
  else if (command === 'build' && args.length === 3) await build(paths, ...args)
  else if (command === 'build-artifact' && args.length === 4) await build(paths, ...args)
  else if (command === 'import-artifact' && args.length === 3) await importArtifact(paths, ...args)
  else if (command === 'import-legacy-static') importLegacyStatic(paths)
  else if (['activate', 'rollback', 'recover'].includes(command)) await activate(paths, command, ...args)
  else if (command === 'check') await check(paths, ...args)
  else throw new Error('Unknown deployment command')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
