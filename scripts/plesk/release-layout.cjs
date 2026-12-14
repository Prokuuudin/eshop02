/* eslint-disable @typescript-eslint/no-require-imports -- Shared with the CommonJS Passenger startup file. */
const fs = require('node:fs')
const path = require('node:path')

function layout(appRoot) {
  const app = fs.realpathSync(appRoot)
  const home = path.join(path.dirname(app), path.basename(app) + '-deploy')
  const stat = fs.lstatSync(home)
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) {
    throw new Error('Deployment directory must be owned by this user with mode 0700')
  }
  return {
    app,
    home,
    releases: path.join(home, 'releases'),
    assets: path.join(home, 'static'),
    current: path.join(home, 'current'),
    pending: path.join(home, 'pending.json'),
    restart: path.join(app, 'tmp', 'restart.txt'),
  }
}

function validReleaseId(id) {
  return typeof id === 'string' && /^[a-f0-9]{40}-[a-z0-9-]{1,48}$/.test(id)
}

function release(layout, id) {
  if (!validReleaseId(id)) throw new Error('Invalid release ID')
  const dir = path.join(layout.releases, id)
  if (fs.realpathSync(dir) !== dir) throw new Error('Release must be a physical directory')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.release.json'), 'utf8'))
  if (manifest.id !== id || manifest.sha !== id.slice(0, 40)) throw new Error('Invalid release manifest')
  return { dir, id, sha: manifest.sha, inventory: manifest.inventory }
}

function activeRelease(paths) {
  const dir = fs.realpathSync(paths.current)
  if (path.dirname(dir) !== paths.releases) throw new Error('Current release is outside releases')
  return release(paths, path.basename(dir))
}

module.exports = { layout, release, activeRelease, validReleaseId }
