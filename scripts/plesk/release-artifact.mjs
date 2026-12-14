/* eslint-disable @typescript-eslint/explicit-module-boundary-types -- The release CLI runs directly as JavaScript. */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import layoutModule from './release-layout.cjs'

const { validReleaseId } = layoutModule

// Web startup and four scheduled tasks share this dependency and source tree.
const roots = [
  '.artifact.json', '.next', 'public', 'node_modules', 'generated/prisma',
  'app', 'components', 'data', 'hooks', 'lib', 'prisma', 'scripts', 'styles', 'types', 'utils',
  'package.json', 'package-lock.json', 'server.js', 'server-client-ip.js', 'next.config.js',
  'prisma.config.ts', 'tsconfig.json', 'proxy.ts',
]
const excluded = [
  // Unanchored: each pattern matches a path component anywhere, so never list app route names.
  '.env*', '.npmrc', '*.log', '*.key', '*.pem', '.cache',
  '.next/cache', '.next/diagnostics', '.next/dev', '.next/trace*',
]
const contains = (file, root) => file === root || file.startsWith(root + '/')

export function artifactRuntime() {
  const { glibcVersionRuntime } = process.report.getReport().header
  if (process.platform !== 'linux' || !process.versions.node.startsWith('24.') || !glibcVersionRuntime) {
    throw new Error('Artifact requires glibc Linux and Node.js 24')
  }
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    abi: process.versions.modules,
    openssl: process.versions.openssl.split('.')[0],
    glibc: glibcVersionRuntime,
  }
}

function compatible(built, target) {
  const version = /^\d+\.\d+$/
  if (!built || !version.test(built.glibc) || !version.test(target.glibc)) return false
  const glibc = value => value.split('.').map(Number)
  const [major, minor] = glibc(built.glibc)
  const [targetMajor, targetMinor] = glibc(target.glibc)
  return ['platform', 'arch', 'abi', 'openssl'].every(key => built[key] === target[key]) &&
    typeof built.node === 'string' && built.node.startsWith('24.') &&
    (targetMajor > major || (targetMajor === major && targetMinor >= minor))
}

function tar(args, options = {}) {
  const result = spawnSync('tar', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8' },
    ...options,
  })
  if (result.status !== 0) throw new Error(`tar failed (${result.signal ?? result.status ?? result.error?.code})`)
  return result.stdout
}

async function digest(file, options) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file, options)) hash.update(chunk)
  return hash.digest('hex')
}

export async function packArtifact(dir, archive, manifest) {
  const destination = path.resolve(archive)
  const temporary = `${destination}.${randomUUID()}.part`
  fs.writeFileSync(path.join(dir, '.artifact.json'), JSON.stringify({
    ...manifest,
    format: 1,
    runtime: artifactRuntime(),
  }), { flag: 'wx' })
  try {
    tar(['-czf', temporary, '--hard-dereference',
      ...excluded.map(pattern => `--exclude=${pattern}`),
      '-C', dir, '--', ...roots])
    // Exclusions must never drop Next.js output, e.g. a route whose name matches a pattern.
    const packed = new Set(tar(['-tzf', temporary, '--quoting-style=literal']).split('\n').map(name => name.replace(/\/$/, '')))
    for (const entry of fs.readdirSync(path.join(dir, '.next'), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const name = path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')
      if (!/^\.next\/(?:cache|diagnostics|dev|trace)/.test(name) && !packed.has(name)) {
        throw new Error(`Artifact is missing build output: ${name}`)
      }
    }
    const sha256 = await digest(temporary)
    // Linking the finished archive refuses to overwrite an existing destination.
    fs.linkSync(temporary, destination)
    console.log(`PACKED ${manifest.id} ${sha256}`)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

function validateNames(archive, options) {
  const names = tar(['-tzf', archive, '--quoting-style=escape'], options).trimEnd().split('\n')
  for (const entry of names) {
    const file = entry.replace(/\/$/, '')
    if (file.includes('\\') || file.split('/').some(part => !part || part === '.' || part === '..') ||
        !roots.some(root => contains(file, root)) ||
        file.split('/').some(part => /^(?:\.env|\.npmrc$|\.cache$)/.test(part)) ||
        /\.(?:log|pem|key)$/.test(file) || contains(file, '.next/cache')) {
      throw new Error('Archive has an unexpected entry')
    }
  }
}

function validateExtracted(dir) {
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() || entry.isDirectory()) continue
    const name = path.join(entry.parentPath, entry.name)
    if (!entry.isSymbolicLink() || path.isAbsolute(fs.readlinkSync(name)) ||
        !fs.realpathSync(name).startsWith(dir + path.sep)) {
      throw new Error('Archive has a non-portable file or symbolic link')
    }
  }
  for (const root of roots) {
    if (fs.realpathSync(path.join(dir, root)) !== path.join(dir, root)) {
      throw new Error('Archive root must be a physical file or directory')
    }
  }
}

export async function unpackArtifact(dir, archive, sha, expectedDigest) {
  const target = artifactRuntime()
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^[a-f0-9]{64}$/.test(expectedDigest)) {
    throw new Error('Import requires a full commit SHA and trusted archive SHA-256')
  }
  const fd = fs.openSync(archive, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o277)) {
      throw new Error('Incoming archive must be a private read-only file owned by the subscription user')
    }
    if (await digest(archive, { fd, autoClose: false, start: 0 }) !== expectedDigest) {
      throw new Error('Archive SHA-256 mismatch')
    }
    // Both tar passes use the same verified inode even if the inbox path is replaced.
    const options = { stdio: ['ignore', 'pipe', 'inherit', fd] }
    const verifiedArchive = '/proc/self/fd/3'
    validateNames(verifiedArchive, options)
    tar(['-xzf', verifiedArchive, '-C', dir, '--no-same-owner', '--no-same-permissions', '--keep-old-files'], options)
  } finally {
    fs.closeSync(fd)
  }
  validateExtracted(dir)
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.artifact.json'), 'utf8'))
  if (manifest.format !== 1 || manifest.sha !== sha || !validReleaseId(manifest.id) ||
      !manifest.id.startsWith(sha + '-') || !manifest.inventory ||
      fs.readFileSync(path.join(dir, '.next', 'BUILD_ID'), 'utf8').trim() !== manifest.id) {
    throw new Error('Artifact manifest or Next.js build ID does not match the requested release')
  }
  if (!compatible(manifest.runtime, target)) throw new Error('Artifact runtime is incompatible with the receiving Linux/Node.js')
  const probe = fileURLToPath(new URL('./check-release-runtime.mjs', import.meta.url))
  const result = spawnSync(process.execPath, ['--conditions=react-server', '--import', 'tsx', probe, dir], {
    cwd: dir,
    env: { PATH: process.env.PATH, NODE_ENV: 'production' },
    timeout: 30_000,
    stdio: 'inherit',
  })
  if (result.status !== 0) throw new Error('Received artifact failed the Next.js, Prisma or sharp runtime probe')
  return manifest
}
